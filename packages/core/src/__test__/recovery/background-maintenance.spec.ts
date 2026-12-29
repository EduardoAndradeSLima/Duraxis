import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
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
    pumpStatistics(): void;
    yieldMaintenanceTurn(): Promise<void>;
    persistStatistics(): Promise<void>;
  };
}

async function fixture(mode: "physical" | "shared" | "independent") {
  const storage = new MemoryStorageDriver();
  const target = mode === "independent" ? new MemoryStorageDriver() : storage;
  const db = new DuraxisDatabase(
    mode === "physical"
      ? { storage, physicalStorage: { strategy: "adaptive", maintenance: { mode: "automatic" } } }
      : {
          storage: target,
          optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: true } },
        },
  );
  const writer = mode === "physical" ? db : new DuraxisDatabase({ storage });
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

async function pendingStatistics(independent = false) {
  const { storage, writer, target, db, close } = await fixture(
    independent ? "independent" : "shared",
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
  const key = new StorageKeyManager().statisticsKey;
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
  const { db, target } = await fixture("physical");
  const work = scheduler(db),
    turn = barrier();
  vi.spyOn(work, "yieldMaintenanceTurn").mockReturnValueOnce(turn.promise);
  const reorganize = vi.spyOn(db, "reorganizePhysicalIndex");
  work.physicalMaintenanceQueue.add("indexes");
  work.pumpStatistics();
  expect(db.getPhysicalMaintenanceStatus().activeTask).toBe("indexes");
  return { db, target, turn, reorganize };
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

it("does not retry statistics persistence while another instance holds maintenance", async () => {
  const { db, attempts, run } = await pendingStatistics();
  await run(async () => {
    await nextTurn();
    expect(attempts).not.toHaveBeenCalled();
    expect(db.getOptimizerMaintenanceStatus().persistencePending).toBe(true);
  });
});

it("persists queued statistics once after another instance releases maintenance without new queries", async () => {
  const { db, statisticsWrites, stored, run, close } = await pendingStatistics();
  await run(async () => {
    expect(statisticsWrites()).toBe(0);
  });
  await vi.waitFor(async () => expect(await stored()).not.toBeNull());
  expect(db.getOptimizerMaintenanceStatus().persistencePending).toBe(false);
  expect(db.getOptimizerMaintenanceStatus().lastFailure).toBeNull();
  await expect(close()).resolves.toBeUndefined();
  expect(statisticsWrites()).toBe(1);
});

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
