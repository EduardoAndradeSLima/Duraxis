import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { storageCoordination } from "../../gc/storage-coordination.js";
import type { Snapshot } from "../../commit/metadata-models.js";
import { DuraxisDatabase } from "../../index.js";
import { StorageKeyManager } from "../../security/storage-key-manager.js";

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function scheduler(db: DuraxisDatabase) {
  return db as unknown as {
    physicalMaintenanceQueue: Set<string>;
    maintenanceTask?: Promise<void>;
    active: ReadonlySet<Snapshot>;
    operations: ReadonlySet<unknown>;
    acquireSnapshot(
      kind: "snapshot",
      initial: undefined,
      administrative: boolean,
    ): Promise<Snapshot>;
    runPhysicalMaintenanceTask(task: string, signal: AbortSignal): Promise<void>;
    pumpStatistics(): void;
    yieldMaintenanceTurn(): Promise<void>;
    persistStatistics(): Promise<void>;
  };
}

async function fixture(mode: "physical" | "shared" | "independent", adaptive = false) {
  const storage = new MemoryStorageDriver();
  const target = mode === "independent" ? new MemoryStorageDriver() : storage;
  const physicalStorage = adaptive
    ? { strategy: "adaptive" as const, maintenance: { mode: "automatic" as const } }
    : undefined;
  const db = new DuraxisDatabase(
    mode === "physical"
      ? {
          storage,
          physicalStorage: {
            strategy: "adaptive",
            maintenance: {
              mode: "automatic",
              expectedRecordReadsPerRecord: 1000,
              minIntervalMs: 1,
            },
          },
        }
      : {
          storage: target,
          physicalStorage,
          optimizer: {
            strategy: "cost-based",
            statistics: { autoAnalyze: false, persist: true, minRefreshIntervalMs: 1000 },
          },
        },
  );
  const writer = mode === "physical" ? db : new DuraxisDatabase({ storage, physicalStorage });
  let closing = false;
  const close = () => {
    closing = true;
    return db.close();
  };
  onTestFinished(async () => {
    await Promise.all([writer !== db && writer.close(), !closing && db.close()]);
  });
  await db.defineCollection({
    name: "items",
    fields: { id: { type: "string", primary: true }, name: { type: "string" } },
    indexes: [],
  });
  await db.transaction((tx) => tx.insertDocument("items", { id: "a", name: "first" }));
  return { storage, writer, target, db, close };
}

async function duringCheckpoint(
  db: DuraxisDatabase,
  storage: MemoryStorageDriver,
  check: () => Promise<void>,
) {
  const entered = barrier(),
    resume = barrier();
  const get = storage.get.bind(storage);
  const reads = vi.spyOn(storage, "get").mockImplementationOnce(async (...args) => {
    entered.release();
    await resume.promise;
    return get(...args);
  });
  const checkpoint = db.checkpointHistory();
  try {
    await Promise.race([
      entered.promise,
      checkpoint.then(() => {
        throw new Error("Checkpoint finished before the read barrier");
      }),
    ]);
    await check();
  } finally {
    resume.release();
    reads.mockRestore();
    await checkpoint;
  }
}

async function pendingStatistics(independent = false, adaptive = false) {
  const { storage, writer, target, db, close } = await fixture(
    independent ? "independent" : "shared",
    adaptive,
  );
  const started = barrier(),
    finish = barrier(),
    turn = barrier();
  // Keep a snapshot open so analyze queues persistence instead of writing inline.
  const transaction = db.transaction(async () => {
    started.release();
    await finish.promise;
  });
  await Promise.race([started.promise, transaction]);
  try {
    await db.analyze("items");
    expect(db.getOptimizerMaintenanceStatus().persistencePending).toBe(true);
    vi.spyOn(scheduler(db), "yieldMaintenanceTurn").mockReturnValueOnce(turn.promise);
  } finally {
    finish.release();
    await transaction;
  }
  const attempts = vi.spyOn(scheduler(db), "persistStatistics");
  const key = (db as unknown as { keys: StorageKeyManager }).keys.statisticsKey;
  const writes = vi.spyOn(target, "put");
  const statisticsWrites = () => writes.mock.calls.filter(([name]) => name === key).length;
  const run = (check: () => Promise<void>) =>
    duringCheckpoint(writer, storage, async () => {
      turn.release();
      await nextTurn();
      await check();
    });
  return { db, attempts, statisticsWrites, stored: () => target.get(key), run, close };
}

async function pendingIndexDiscovery() {
  const { db, target, close } = await fixture("physical");
  const work = scheduler(db),
    turn = barrier();
  vi.spyOn(work, "yieldMaintenanceTurn").mockReturnValueOnce(turn.promise);
  const reorganize = vi.spyOn(db, "reorganizePhysicalIndex");
  work.physicalMaintenanceQueue.add("indexes");
  work.pumpStatistics();
  expect(db.getPhysicalMaintenanceStatus().activeTask).toBe("indexes");
  return { db, target, turn, reorganize, close };
}

it("defers index discovery selected before a history checkpoint and resumes it afterwards", async () => {
  const { db, target, turn, reorganize } = await pendingIndexDiscovery();
  await duringCheckpoint(db, target, async () => {
    const reads = vi.mocked(target.get);
    turn.release();
    await nextTurn();
    expect(reads).toHaveBeenCalledTimes(1);
    expect(reorganize).not.toHaveBeenCalled();
  });
  await vi.waitFor(() => {
    expect(reorganize).toHaveBeenCalledTimes(1);
    expect(db.getPhysicalMaintenanceStatus().activeTask).toBeNull();
  });
  expect(db.getPhysicalMaintenanceStatus().lastFailure).toBeNull();
});

it("discards paused index discovery cancelled during a history checkpoint", async () => {
  const { db, target, turn, reorganize } = await pendingIndexDiscovery();
  await duringCheckpoint(db, target, async () => {
    db.pausePhysicalMaintenance();
    db.cancelPhysicalMaintenance();
    turn.release();
    await nextTurn();
    expect(db.getPhysicalMaintenanceStatus().activeTask).toBeNull();
    expect.soft(db.getPhysicalMaintenanceStatus().queuedTasks).toBe(0);
  });

  db.resumePhysicalMaintenance();
  await vi.waitFor(() => {
    expect(db.getPhysicalMaintenanceStatus()).toMatchObject({ activeTask: null, queuedTasks: 0 });
  });
  expect(reorganize).not.toHaveBeenCalled();
});

it("retains index discovery resumed before the paused task yields back during a checkpoint", async () => {
  const { db, target, turn, reorganize } = await pendingIndexDiscovery();
  await duringCheckpoint(db, target, async () => {
    db.pausePhysicalMaintenance();
    db.resumePhysicalMaintenance();
    turn.release();
    await nextTurn();
    expect(db.getPhysicalMaintenanceStatus().activeTask).toBeNull();
    expect.soft(db.getPhysicalMaintenanceStatus().queuedTasks).toBe(1);
    expect(reorganize).not.toHaveBeenCalled();
  });

  await vi.waitFor(() => {
    expect(reorganize).toHaveBeenCalledTimes(1);
    expect(db.getPhysicalMaintenanceStatus()).toMatchObject({
      activeTask: null,
      queuedTasks: 0,
      lastFailure: null,
    });
  });
});

it.each([
  { actions: ["pause", "resume"], calls: 1 },
  { actions: ["cancel", "pause", "resume"], calls: 0 },
  { actions: ["pause", "cancel", "resume"], calls: 0 },
  { actions: ["pause", "close"], calls: 0 },
] as const)(
  "respects $actions before index discovery starts without a checkpoint",
  async ({ actions, calls }) => {
    const { db, turn, reorganize, close } = await pendingIndexDiscovery();
    let closing: Promise<void> | undefined;
    for (const action of actions) {
      if (action === "pause") db.pausePhysicalMaintenance();
      else if (action === "cancel") db.cancelPhysicalMaintenance();
      else if (action === "resume") db.resumePhysicalMaintenance();
      else if (action === "close") closing = close();
    }
    turn.release();
    await scheduler(db).maintenanceTask;
    if (closing) await closing;

    await vi.waitFor(() => {
      expect(scheduler(db).maintenanceTask).toBeUndefined();
      expect(db.getPhysicalMaintenanceStatus()).toMatchObject({
        queuedTasks: 0,
        lastFailure: null,
      });
      expect(reorganize).toHaveBeenCalledTimes(calls);
    });
  },
);

for (const task of ["index:primary", "record:items"]) {
  it.each(["pause", "cancel", "resume"])(
    `handles %s during the first transaction read for ${task}`,
    async (action) => {
      const { db, storage } = await fixture("physical");
      const work = scheduler(db);
      const get = storage.get.bind(storage);
      const read = vi.spyOn(storage, "get").mockImplementationOnce(async (...args) => {
        const data = await get(...args);
        if (action === "cancel") db.cancelPhysicalMaintenance();
        else {
          db.pausePhysicalMaintenance();
          if (action === "resume") db.resumePhysicalMaintenance();
        }
        return data;
      });
      work.physicalMaintenanceQueue.add(task);
      work.pumpStatistics();
      await work.maintenanceTask;
      expect(read).toHaveBeenCalled();
      if (action === "pause") {
        expect(work.physicalMaintenanceQueue.has(task)).toBe(true);
        db.resumePhysicalMaintenance();
      }
      await vi.waitFor(() => expect(work.maintenanceTask).toBeUndefined());
      expect(db.getPhysicalMaintenanceStatus()).toMatchObject({
        queuedTasks: 0,
        completedBatches: action === "cancel" ? 0 : 1,
        lastFailure: null,
      });
      expect(work.active.size).toBe(0);
      expect(work.operations.size).toBe(0);
    },
  );
}

async function runPhysicalTask(db: DuraxisDatabase, task: string) {
  const work = scheduler(db);
  work.physicalMaintenanceQueue.add(task);
  work.pumpStatistics();
  await work.maintenanceTask;
  await vi.waitFor(() => {
    expect(work.maintenanceTask).toBeUndefined();
    expect(db.getPhysicalMaintenanceStatus().queuedTasks).toBe(0);
  });
  expect(work.active.size).toBe(0);
  expect(work.operations.size).toBe(0);
}

it.each([false, true])(
  "schedules the primary index after discovery unless cancelled (cancel=%s)",
  async (cancel) => {
    const { db } = await fixture("physical");
    const work = scheduler(db);
    const acquire = work.acquireSnapshot.bind(work);
    const reorganize = vi.spyOn(db, "reorganizePhysicalIndex");
    let foundPrimary = false;
    vi.spyOn(work, "acquireSnapshot").mockImplementationOnce(async (...args) => {
      const snapshot = await acquire(...args);
      foundPrimary = Boolean(snapshot.manifest.primaryRoot);
      if (cancel) db.cancelPhysicalMaintenance();
      return snapshot;
    });

    await runPhysicalTask(db, "indexes");
    expect(foundPrimary).toBe(true);
    await db.verifyIntegrity();
    expect(reorganize).toHaveBeenCalledTimes(cancel ? 0 : 1);
    if (!cancel)
      expect(reorganize).toHaveBeenCalledWith(expect.objectContaining({ index: "primary" }));
  },
);

it.each([false, true])(
  "schedules the next record batch unless cancelled after commit (cancel=%s)",
  async (cancel) => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false } },
      physicalStorage: {
        strategy: "adaptive",
        maintenance: {
          mode: "automatic",
          minimumSamples: 128,
          minIntervalMs: 1,
          maxBatchRecords: 2,
          expectedRecordReadsPerRecord: 1000,
        },
      },
    });
    onTestFinished(() => db.close());
    db.pausePhysicalMaintenance();
    await db.defineCollection({
      name: "wide",
      allowAdditionalFields: false,
      fields: {
        id: { type: "number", primary: true },
        small: { type: "number" },
        large: { type: "string" },
      },
      indexes: [],
    });
    const large = "x".repeat(32768);
    await db.transaction(async (tx) => {
      for (let id = 0; id < 3; id++) await tx.insertDocument("wide", { id, small: id, large });
    });
    // Collect evidence for selective reads without starting maintenance during setup.
    for (let i = 0; i < 130; i++)
      await db.queryAll({
        collection: "wide",
        where: { type: "comparison", field: "$id", operator: "eq", value: 0 },
        projection: ["small"],
      });
    db.resumePhysicalMaintenance();

    const convert = db.reorganizePhysicalRecords.bind(db);
    const batches = vi
      .spyOn(db, "reorganizePhysicalRecords")
      .mockImplementationOnce(async (...args) => {
        const result = await convert(...args);
        if (cancel) db.cancelPhysicalMaintenance();
        return result;
      });
    await runPhysicalTask(db, "record:wide");
    expect(db.getPhysicalMaintenanceStatus()).toMatchObject({
      completedBatches: cancel ? 1 : 2,
      lastFailure: null,
      lastDecision: { state: cancel ? "committed" : "deferred" },
    });
    await expect(batches.mock.results[0]!.value).resolves.toMatchObject({
      converted: 2,
      continuation: 1,
    });
    db.pausePhysicalMaintenance();
    await db.verifyIntegrity();
    for (let id = 0; id < 3; id++)
      expect(await db.getDocument("wide", id)).toEqual({ small: id, large });
    expect(batches).toHaveBeenCalledTimes(cancel ? 1 : 2);
  },
);

it.each([false, true])(
  "resumes statistics once after a shared checkpoint (physical maintenance paused: %s)",
  async (paused) => {
    const { db, attempts, run, statisticsWrites, stored, close } = await pendingStatistics(
      false,
      paused,
    );
    if (paused) db.pausePhysicalMaintenance();
    await run(async () => {
      await nextTurn();
      expect(attempts).not.toHaveBeenCalled();
      expect(db.getOptimizerMaintenanceStatus().persistencePending).toBe(true);
      expect(statisticsWrites()).toBe(0);
    });
    await vi.waitFor(async () => expect(await stored()).not.toBeNull());
    expect(db.getOptimizerMaintenanceStatus().persistencePending).toBe(false);
    expect(db.getOptimizerMaintenanceStatus().lastFailure).toBeNull();
    await expect(close()).resolves.toBeUndefined();
    expect(statisticsWrites()).toBe(1);
  },
);

it("does not wake a waiting instance after it closes", async () => {
  const { db, statisticsWrites, run, close } = await pendingStatistics();
  const pump = vi.spyOn(scheduler(db), "pumpStatistics");
  await run(async () => {
    await expect.soft(close()).resolves.toBeUndefined();
    pump.mockClear();
  });
  await nextTurn();
  expect(pump).not.toHaveBeenCalled();
  expect(statisticsWrites()).toBe(0);
});

it("allows statistics persistence on an independent driver during a checkpoint", async () => {
  const { db, statisticsWrites, stored, run } = await pendingStatistics(true);
  await run(async () => {
    await vi.waitFor(async () => expect(await stored()).not.toBeNull());
    expect(statisticsWrites()).toBe(1);
    expect(db.getOptimizerMaintenanceStatus().persistencePending).toBe(false);
  });
});

it.each(["gc", "migration"])("releases both successful and failed %s operations", async (kind) => {
  const { db, storage } = await fixture("physical");
  const other = new MemoryStorageDriver();
  const target = new DuraxisDatabase({
    storage: other,
    namespace: "destination",
    physicalStorage: { strategy: "adaptive", maintenance: { mode: "automatic", minIntervalMs: 1 } },
  });
  onTestFinished(() => target.close());
  const sourceState = storageCoordination(storage);
  const states = kind === "gc" ? [sourceState] : [sourceState, storageCoordination(other)];
  const workers = (kind === "gc" ? [db] : [db, target]).map(scheduler);
  const get = storage.get.bind(storage);
  for (const fail of [true, false]) {
    const error = new Error("maintenance read failed");
    const runs = workers.map((work) => vi.spyOn(work, "runPhysicalMaintenanceTask").mockClear());
    let registered = false;
    const reads = vi.spyOn(storage, "get").mockImplementation(async (...args) => {
      if (sourceState.maintenance && !registered) {
        registered = true;
        for (const work of workers) {
          work.physicalMaintenanceQueue.add("indexes");
          work.pumpStatistics();
          expect(work.maintenanceTask).toBeUndefined();
        }
        if (fail) throw error;
      }
      return get(...args);
    });
    try {
      const operation =
        kind === "gc"
          ? db.collectGarbage(storage, { dryRun: true })
          : db.migratePhysicalStorage(target, { authorize: true });
      if (fail) await expect(operation).rejects.toThrow(error.message);
      else await operation;
      states.forEach((state) => {
        expect(state.maintenance).toBe(false);
        expect(state.maintenanceWaiters.size).toBe(0);
      });
      await vi.waitFor(() => {
        workers.forEach((work, i) => {
          expect(runs[i]).toHaveBeenCalledWith("indexes", expect.any(AbortSignal));
          expect(work.maintenanceTask).toBeUndefined();
          expect(work.physicalMaintenanceQueue.size).toBe(0);
        });
      });
    } finally {
      reads.mockRestore();
    }
  }
});

it("isolates a failed wake-up from the checkpoint and other waiting instances", async () => {
  const { db, storage } = await fixture("physical");
  const waiters = [1, 2].map(
    () =>
      new DuraxisDatabase({
        storage,
        physicalStorage: { strategy: "adaptive", maintenance: { mode: "automatic" } },
      }),
  );
  const [first, second] = waiters as [DuraxisDatabase, DuraxisDatabase];
  const state = storageCoordination(storage);
  onTestFinished(async () => {
    await Promise.allSettled(waiters.map((d) => d.close()));
  });
  const next = vi.spyOn(second, "reorganizePhysicalIndex");
  await duringCheckpoint(db, storage, async () => {
    for (const instance of waiters) {
      const work = scheduler(instance);
      work.physicalMaintenanceQueue.add("indexes");
      work.pumpStatistics();
      work.pumpStatistics();
    }
    expect(state.maintenanceWaiters.size).toBe(2);
    vi.spyOn(scheduler(first), "pumpStatistics").mockImplementationOnce(() => {
      throw new Error("scheduler failed");
    });
  });
  expect(state.maintenanceWaiters.size).toBe(0);
  await vi.waitFor(() => expect(next).toHaveBeenCalledTimes(1));
  await expect(first.close()).rejects.toThrow(AggregateError);
  await second.close();
});

it("waits for the statistics retry deadline after a conditional write conflict", async () => {
  const { storage, db } = await fixture("shared");
  const work = scheduler(db);
  const attempts = vi.spyOn(work, "persistStatistics");
  const put = vi
    .spyOn(storage, "put")
    .mockResolvedValueOnce({ success: false, reason: "conflict" });
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    await db.analyze("items");
    await work.maintenanceTask;
    expect(db.getOptimizerMaintenanceStatus().persistencePending).toBe(true);
    await vi.advanceTimersByTimeAsync(999);
    await nextTurn();
    expect(attempts).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await work.maintenanceTask;
    expect(put).toHaveBeenCalledTimes(2);
    expect(db.getOptimizerMaintenanceStatus().persistencePending).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
