import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { StorageError } from "@duraxis/storage";
import { DuraxisDatabase } from "../../../database/duraxis-database.js";
import {
  choosePhysicalDesign,
  estimatePhysicalCodecCpuCost,
} from "../../../physical/strategies/adaptive/physical-design-optimizer.js";
import { STORAGE_COST_PROFILES } from "../../../query/planner/optimizer-options.js";
import { createAdaptiveMetadata } from "../../../physical/strategies/adaptive/metadata.js";
import { BinaryCodec } from "../../../physical/codecs/binary/binary-codec.js";
import { createAdaptiveReferences } from "../../../physical/strategies/adaptive/references.js";
import { rootPolicy } from "../../../physical/codecs/binary/policy-format.js";
import { RecordWorkloads } from "../../../physical/strategies/adaptive/record-workload.js";
import { databaseScope, resourceLimits } from "../../../resources/resource-manager.js";

it("ranks physical policies deterministically, handles evidence and pricing, and separates objectives", () => {
  expect(estimatePhysicalCodecCpuCost(10, 640, 2)).toBe(20);
  expect(estimatePhysicalCodecCpuCost(undefined, 640, 2)).toBe(20);
  expect(estimatePhysicalCodecCpuCost(20, 640, 2)).toBeGreaterThan(
    estimatePhysicalCodecCpuCost(undefined, 640, 2),
  );
  const policies = [4096, 65536].map((size) => ({ maxKeys: 4096, maxNodeBytes: size }));
  const workload = {
    samples: 128,
    confidence: 0.9,
    entries: 1000000,
    entryBytes: 128,
    pointReads: 128,
    rangeRows: 0,
    writes: 0,
    cacheHitRate: 0.2,
    horizonOperations: 100000,
    maintenanceBytes: 100000,
  };
  const memory = choosePhysicalDesign(policies, workload, STORAGE_COST_PROFILES.memory, "memory"),
    latency = choosePhysicalDesign(policies, workload, STORAGE_COST_PROFILES.memory, "latency");
  expect(memory.policy.maxNodeBytes).toBe(4096);
  expect(latency.policy.maxNodeBytes).toBe(65536);
  for (const objective of ["balanced", "latency", "throughput", "memory", "monetary-cost"] as const)
    expect(
      choosePhysicalDesign(policies, workload, STORAGE_COST_PROFILES.memory, objective),
    ).toEqual(choosePhysicalDesign(policies, workload, STORAGE_COST_PROFILES.memory, objective));
  expect(
    choosePhysicalDesign(
      policies,
      { ...workload, samples: 0 },
      STORAGE_COST_PROFILES.memory,
      "latency",
    ).policy,
  ).toEqual(policies[0]);
  const unpriced = choosePhysicalDesign(
    policies,
    workload,
    STORAGE_COST_PROFILES.s3,
    "monetary-cost",
  );
  expect(unpriced.candidates.every((candidate) => candidate.monetaryCostUsd === undefined)).toBe(
    true,
  );
  const priced = choosePhysicalDesign(
    policies,
    workload,
    { ...STORAGE_COST_PROFILES.s3, requestPriceUsd: 0.0000004, transferPricePerGbUsd: 0.09 },
    "monetary-cost",
    { writeRequestPriceUsd: 0.000005 },
  );
  expect(
    priced.candidates.every((candidate) => typeof candidate.monetaryCostUsd === "number"),
  ).toBe(true);
  const retained = choosePhysicalDesign(
    policies,
    { ...workload, entries: 100, horizonMonths: 6 },
    {
      ...STORAGE_COST_PROFILES.s3,
      requestPriceUsd: 0,
      transferPricePerGbUsd: 0,
      storagePricePerGbMonthUsd: 0.023,
    },
    "monetary-cost",
    { writeRequestPriceUsd: 0 },
  );
  expect(retained.policy.maxNodeBytes).toBe(4096);
  expect(
    retained.candidates.every(
      (candidate) => candidate.retentionCostUsd! > 0 && candidate.monetaryCostUsd! > 0,
    ),
  ).toBe(true);

  const pointHeavy = choosePhysicalDesign(
    policies,
    { ...workload, entries: 1_000_000, pointReads: 100_000, rangeRows: 0, writes: 0 },
    STORAGE_COST_PROFILES.disk,
    "latency",
  );
  const writeHeavy = choosePhysicalDesign(
    policies,
    { ...workload, entries: 1_000_000, pointReads: 0, rangeRows: 0, writes: 100_000 },
    {
      ...STORAGE_COST_PROFILES.memory,
      requestCost: 0,
      randomReadCost: 0,
      readByteCost: 0,
      cpuUnitCost: 0,
    },
    "memory",
  );
  expect(pointHeavy.policy.maxNodeBytes).not.toBe(writeHeavy.policy.maxNodeBytes);
});

it("decays old record projections when a workload shifts and persists the bounded observations", () => {
  const scope = databaseScope(resourceLimits()),
    workloads = new RecordWorkloads(scope);
  try {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const event = { requests: 1, bytes: 128, decodedBytes: 64, cacheHits: 0 };
    for (let index = 0; index < 128; index++) workloads.observe("items", ["large"], event);
    vi.setSystemTime(new Date("2026-01-01T00:30:00Z"));
    for (let index = 0; index < 128; index++) workloads.observe("items", ["small"], event);
    const shifted = workloads.workload("items");
    expect(shifted.groups.find((group) => group.fields?.[0] === "small")?.weight).toBeGreaterThan(
      shifted.groups.find((group) => group.fields?.[0] === "large")?.weight ?? 1,
    );
    workloads.observeWrite("items", 512, 0.5);
    const restored = new RecordWorkloads(scope);
    restored.restore(workloads.snapshot());
    expect(restored.snapshot()).toEqual(workloads.snapshot());
    restored.close();
  } finally {
    vi.useRealTimers();
    workloads.close();
    scope.close();
  }
});

it("persists physical observations and invalidates them with layout/lineage changes", async () => {
  const storage = new MemoryStorageDriver(),
    options = {
      storage,
      physicalStorage: { strategy: "adaptive" as const },
      optimizer: { statistics: { persist: true, autoAnalyze: false } },
    };
  let db = new DuraxisDatabase(options);
  try {
    const schema = {
      name: "items",
      fields: {
        id: { type: "number" as const, primary: true },
        value: { type: "number" as const },
      },
      indexes: [],
    };
    await db.defineCollection(schema);
    await db.transaction((tx) => tx.insertDocument("items", { id: 1, value: 1 }));
    await db.queryAll({ collection: "items" });
    await db.transaction(async (tx) => {
      await tx.getDocument("items", 1);
      await tx.getDocument("items", 1);
    });
    const primary = (
      db.getMetrics().physical!.observations as {
        entries: [string, { cacheHits: number; pageReads: number; readBytes: number }][];
      }
    ).entries.find(([name]) => name === "primary")![1];
    expect(primary.cacheHits).toBeGreaterThan(0);
    expect(primary.pageReads).toBeGreaterThan(0);
    expect(primary.readBytes).toBeGreaterThan(0);
    await db.analyze("items", { persist: true });
    expect((db.getMetrics().physical!.recordObservations as unknown[]).length).toBeGreaterThan(0);
    await db.close();
    db = new DuraxisDatabase(options);
    await db.getCollectionDefinitions();
    expect((db.getMetrics().physical!.recordObservations as unknown[]).length).toBeGreaterThan(0);
    await db.transaction((tx) =>
      tx.alterCollection("items", {
        ...schema,
        fields: { ...schema.fields, extra: { type: "boolean" } },
      }),
    );
    await db.getCollectionDefinitions();
    expect(db.getMetrics().physical!.recordObservations).toEqual([]);
  } finally {
    await db.close();
  }
});

it("selects a record policy from bounded observed field combinations and retains conservative defaults without evidence", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    physicalStorage: { strategy: "adaptive" },
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } },
  });
  try {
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
    await db.transaction((tx) =>
      tx.insertDocument("wide", { id: 1, small: 42, large: "x".repeat(32768) }),
    );
    expect(
      (await db.reorganizePhysicalRecords("wide", { authorize: true, expectedReads: 1000 }))
        .converted,
    ).toBe(0);
    for (let n = 0; n < 128; n++)
      await db.queryAll({
        collection: "wide",
        where: { type: "comparison", field: "$id", operator: "eq", value: 1 },
        projection: ["small"],
      });
    const result = await db.reorganizePhysicalRecords("wide", {
      authorize: true,
      expectedReads: 1000,
    });
    expect(result.policy).toBe("selective");
    expect(result.converted).toBe(1);
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});

it("rebuilds a qualified index with CoW, persists its policy and cooldown, and preserves reads across reopen", async () => {
  const storage = new MemoryStorageDriver();
  const options = {
    storage,
    physicalStorage: {
      strategy: "adaptive" as const,
      indexes: {
        policy: "adaptive" as const,
        pageBytes: { min: 4096, target: 16384, max: 65536 },
        maintenance: { mode: "manual" as const },
      },
    },
    optimizer: { objective: "memory" as const },
  };
  let db = new DuraxisDatabase(options);
  try {
    await db.defineCollection({
      name: "items",
      fields: { id: { type: "number", primary: true }, value: { type: "number" } },
      indexes: [],
    });
    await db.transaction(async (tx) => {
      for (let i = 0; i < 180; i++) await tx.insertDocument("items", { id: i, value: i });
    });
    for (let i = 0; i < 128; i++) await db.getDocument("items", i);
    const refs = createAdaptiveReferences(
        "__duraxis/v1",
        new BinaryCodec().references,
        new BinaryCodec().layouts,
      ),
      meta = createAdaptiveMetadata(
        "__duraxis/v1",
        refs,
        undefined,
        undefined,
        new BinaryCodec().metadata,
      );
    const before = meta.decodeManifest((await storage.get(refs.manifestKey))!.data),
      oldRoot = before.primaryRoot!;
    expect(rootPolicy(oldRoot).maxNodeBytes).toBe(65536);
    expect(rootPolicy(oldRoot).leafBytes).toBe(16384);
    expect(rootPolicy(oldRoot).internalBytes).toBe(16384);
    const put = storage.put.bind(storage),
      failed = vi.spyOn(storage, "put").mockImplementation((key, bytes, options) => {
        if (key.includes("/indexes/nodes/")) throw Error("rebuild storage fault");
        return put(key, bytes, options);
      });
    await expect(
      db.reorganizePhysicalIndex({
        authorize: true,
        index: "primary",
        targetPageBytes: 4096,
        maxBytes: 2 * 1024 * 1024,
      }),
    ).rejects.toThrow("rebuild storage fault");
    failed.mockRestore();
    expect(meta.decodeManifest((await storage.get(refs.manifestKey))!.data).primaryRoot).toBe(
      oldRoot,
    );
    const result = await db.reorganizePhysicalIndex({
      authorize: true,
      index: "primary",
      targetPageBytes: 4096,
      maxBytes: 2 * 1024 * 1024,
    });
    expect(result.changed).toBe(true);
    const after = meta.decodeManifest((await storage.get(refs.manifestKey))!.data);
    expect(rootPolicy(after.primaryRoot!).maxNodeBytes).toBe(65536);
    expect(rootPolicy(after.primaryRoot!).leafBytes).toBe(4096);
    expect(rootPolicy(after.primaryRoot!).internalBytes).toBe(4096);
    expect(rootPolicy(oldRoot).maxNodeBytes).toBe(65536);
    expect(rootPolicy(oldRoot).leafBytes).toBe(16384);
    expect(after.physicalMaintenance?.get("primary")).toBeGreaterThan(0);
    expect(await db.getDocument("items", 42)).toEqual({ value: 42 });
    await db.verifyIntegrity();
    await db.close();
    db = new DuraxisDatabase({
      ...options,
      physicalStorage: {
        strategy: "adaptive",
        indexes: { policy: "fixed", pageBytes: { target: 65536 } },
      },
    });
    await db.transaction((tx) => tx.insertDocument("items", { id: 200, value: 200 }));
    const reopened = meta.decodeManifest((await storage.get(refs.manifestKey))!.data);
    expect(rootPolicy(reopened.primaryRoot!).maxNodeBytes).toBe(65536);
    expect(rootPolicy(reopened.primaryRoot!).leafBytes).toBe(4096);
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});

it("converts records in bounded CoW batches using measured authenticated ranges while retaining historical layouts", async () => {
  const storage = new MemoryStorageDriver(),
    options = {
      storage,
      physicalStorage: { strategy: "adaptive" as const, records: { policy: "compact" as const } },
    };
  let db = new DuraxisDatabase(options);
  try {
    await db.defineCollection({
      name: "wide",
      allowAdditionalFields: false,
      fields: {
        id: { type: "number", primary: true },
        small: { type: "number" },
        large: { type: "string" },
        created: { type: "date", immutable: true, default: { kind: "now" } },
        updated: { type: "date", default: { kind: "now" }, onUpdate: { kind: "now" } },
      },
      indexes: [{ name: "small", field: "small", unique: false }],
    });
    await db.transaction(async (tx) => {
      for (let id = 0; id < 5; id++)
        await tx.insertDocument("wide", { id, small: id, large: "x".repeat(32768) });
    });
    const before = await db.queryAll({ collection: "wide" });
    await db.transaction(async (snapshot) => {
      expect(await snapshot.getDocument("wide", 0)).toEqual(before[0]!.document);
      let after: import("../../../generation/primary-key.js").PrimaryKeyValue | undefined,
        total = 0;
      do {
        const result = await db.reorganizePhysicalRecords("wide", {
          authorize: true,
          projectedFields: ["small"],
          expectedReads: 1000,
          after,
          maxRecords: 2,
        });
        expect(result.policy).toBe("selective");
        expect(result.converted).toBeGreaterThan(0);
        total += result.converted;
        after = result.continuation ?? undefined;
      } while (after !== undefined);
      expect(total).toBe(5);
      expect(await snapshot.getDocument("wide", 0)).toEqual(before[0]!.document);
    });
    expect(await db.queryAll({ collection: "wide" })).toEqual(before);
    expect(
      (
        await db.reorganizePhysicalRecords("wide", {
          authorize: true,
          policy: "compact",
          expectedReads: 1,
        })
      ).converted,
    ).toBe(0);
    await db.verifyIntegrity();
    await db.close();
    db = new DuraxisDatabase(options);
    await db.transaction((tx) => tx.insertDocument("wide", { id: 6, small: 6, large: "later" }));
    const inserted = await db.getDocument("wide", 6);
    expect(inserted).toEqual({
      small: 6,
      large: "later",
      created: expect.any(String),
      updated: inserted!.created,
    });
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});

it("runs opt-in physical maintenance in a bounded background batch and leaves manual mode as the default", async () => {
  const storage = new MemoryStorageDriver(),
    db = new DuraxisDatabase({
      storage,
      optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false } },
      physicalStorage: {
        strategy: "adaptive",
        maintenance: {
          mode: "automatic",
          minimumSamples: 128,
          minIntervalMs: 1,
          maxBatchRecords: 2,
          maxBatchEntries: 1000,
          maxBatchBytes: 1024 * 1024,
          maxWorkingBytes: 4 * 1024 * 1024,
          horizonOperations: 1000,
          expectedRecordReadsPerRecord: 1000,
        },
      },
    }),
    recordDecisions: unknown[] = [];
  const reorganizeRecords = db.reorganizePhysicalRecords.bind(db);
  vi.spyOn(db, "reorganizePhysicalRecords").mockImplementation(async (...args) => {
    const decision = await reorganizeRecords(...args);
    recordDecisions.push(decision);
    return decision;
  });
  try {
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
    await db.transaction(async (tx) => {
      await tx.insertDocument("wide", { id: 0, small: 0, large: "x".repeat(32768) });
    });
    expect(db.getPhysicalMaintenanceStatus().mode).toBe("automatic");
    expect(db.getPhysicalMaintenanceStatus().lastDecision).toBeNull();
    db.pausePhysicalMaintenance();
    for (let index = 0; index < 130; index++)
      await db.queryAll({
        collection: "wide",
        where: { type: "comparison", field: "$id", operator: "eq", value: 0 },
        projection: ["small"],
      });
    db.resumePhysicalMaintenance();
    (
      db as unknown as { requestPhysicalMaintenance(collection: string): void }
    ).requestPhysicalMaintenance("wide");
    let recordDecision: unknown;
    await vi.waitFor(() => {
      expect(recordDecisions.length).toBeGreaterThan(0);
      recordDecision = recordDecisions[0];
    });
    expect(recordDecision).toMatchObject({
      policy: "selective",
      currentPolicy: "compact",
    });
    expect(
      (recordDecision as { candidates: { estimatedCodecMs: number }[] }).candidates.every(
        (candidate) => candidate.estimatedCodecMs > 0,
      ),
    ).toBe(true);
    const internals = db as unknown as {
      maintenanceTask?: Promise<void>;
      physicalMaintenanceQueue: Set<string>;
    };
    await vi.waitFor(() => {
      expect(internals.maintenanceTask).toBeUndefined();
      expect(internals.physicalMaintenanceQueue.size).toBe(0);
    });
    expect(recordDecisions.length).toBeLessThanOrEqual(2);
    expect(
      recordDecisions.filter((decision) => (decision as { converted: number }).converted > 0),
    ).toHaveLength(1);
    expect(db.getPhysicalMaintenanceStatus().completedBatches).toBeGreaterThanOrEqual(
      recordDecisions.length,
    );
    expect((await db.getDocument("wide", 0))?.small).toBe(0);
    await db.verifyIntegrity();
    db.pausePhysicalMaintenance();
    expect(db.getPhysicalMaintenanceStatus().state).toBe("paused");
    db.resumePhysicalMaintenance();
    db.cancelPhysicalMaintenance();
  } finally {
    await db.close();
  }
  const manual = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    physicalStorage: { strategy: "adaptive" },
  });
  try {
    expect(manual.getPhysicalMaintenanceStatus().mode).toBe("manual");
    expect(manual.getPhysicalMaintenanceStatus().state).toBe("disabled");
  } finally {
    await manual.close();
  }
});

it("can suppress automatic workload observations without running controller maintenance", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    physicalStorage: {
      strategy: "adaptive",
      maintenance: { mode: "automatic", observeWorkload: false, minimumSamples: 32 },
    },
  });
  try {
    await db.defineCollection({
      name: "items",
      fields: { id: { type: "number", primary: true }, value: { type: "number" } },
      indexes: [],
    });
    await db.transaction(async (tx) => {
      for (let id = 0; id < 64; id++) await tx.insertDocument("items", { id, value: id });
    });
    for (let index = 0; index < 128; index++)
      await db.queryAll({
        collection: "items",
        where: { type: "comparison", field: "$id", operator: "eq", value: index % 64 },
        projection: ["value"],
      });
    expect(db.getPhysicalMaintenanceStatus()).toMatchObject({ state: "idle", queuedTasks: 0 });
    expect(await db.getDocument("items", 1)).toEqual({ value: 1 });
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});

it.each(["pause", "cancel", "shutdown"] as const)(
  "prevents an automatic rewrite when %s wins the scheduling gap",
  async (action) => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      physicalStorage: {
        strategy: "adaptive",
        maintenance: { mode: "automatic", expectedRecordReadsPerRecord: 1000 },
      },
    });
    let release!: () => void, scheduled!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve)),
      reached = new Promise<void>((resolve) => (scheduled = resolve)),
      internals = db as unknown as {
        physicalMaintenanceQueue: Set<string>;
        maintenanceTask?: Promise<void>;
        yieldMaintenanceTurn(): Promise<void>;
      },
      reorganization = vi.spyOn(db, "reorganizePhysicalRecords");
    vi.spyOn(internals, "yieldMaintenanceTurn").mockImplementation(async () => {
      scheduled();
      await gate;
    });
    internals.physicalMaintenanceQueue.add("record:items");
    (internals as unknown as { pumpStatistics(): void }).pumpStatistics();
    await reached;

    let closing: Promise<void> | undefined;
    if (action === "pause") db.pausePhysicalMaintenance();
    else if (action === "cancel") db.cancelPhysicalMaintenance();
    else closing = db.close();
    release();
    await internals.maintenanceTask;
    if (closing) await closing;

    expect(reorganization).not.toHaveBeenCalled();
    if (action === "pause") {
      expect(db.getPhysicalMaintenanceStatus()).toMatchObject({ state: "paused", queuedTasks: 1 });
      db.cancelPhysicalMaintenance();
    } else if (action === "cancel")
      expect(db.getPhysicalMaintenanceStatus()).toMatchObject({ state: "idle", queuedTasks: 0 });
    else expect(db.getPhysicalMaintenanceStatus().queuedTasks).toBe(0);
    if (action !== "shutdown") await db.close();
  },
);

it("cancels active automatic work and leaves the committed record intact", async () => {
  const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      physicalStorage: {
        strategy: "adaptive",
        maintenance: { mode: "automatic", expectedRecordReadsPerRecord: 1000 },
      },
    }),
    internals = db as unknown as {
      physicalMaintenanceQueue: Set<string>;
      maintenanceTask?: Promise<void>;
      runPhysicalMaintenanceTask(task: string, signal: AbortSignal): Promise<void>;
      yieldMaintenanceTurn(): Promise<void>;
      pumpStatistics(): void;
    };
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => (entered = resolve)),
    gate = new Promise<void>((resolve) => (release = resolve)),
    reorganization = vi.spyOn(db, "reorganizePhysicalRecords");
  try {
    await db.defineCollection({
      name: "items",
      fields: { id: { type: "number", primary: true }, value: { type: "number" } },
      indexes: [],
    });
    await db.transaction((tx) => tx.insertDocument("items", { id: 1, value: 10 }));
    vi.spyOn(internals, "yieldMaintenanceTurn").mockResolvedValue();
    vi.spyOn(internals, "runPhysicalMaintenanceTask").mockImplementation(async (_task, signal) => {
      entered();
      await gate;
      signal.throwIfAborted();
      await db.reorganizePhysicalRecords("items", { authorize: true, expectedReads: 1000 });
    });
    internals.physicalMaintenanceQueue.add("record:items");
    internals.pumpStatistics();
    await started;
    db.cancelPhysicalMaintenance();
    release();
    await internals.maintenanceTask;
    expect(reorganization).not.toHaveBeenCalled();
    expect(await db.getDocument("items", 1)).toEqual({ value: 10 });
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});

it("keeps foreground reads and writes valid while automatic maintenance is queued", async () => {
  const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      physicalStorage: {
        strategy: "adaptive",
        maintenance: { mode: "automatic", expectedRecordReadsPerRecord: 1000 },
      },
    }),
    internals = db as unknown as {
      physicalMaintenanceQueue: Set<string>;
      maintenanceTask?: Promise<void>;
      yieldMaintenanceTurn(): Promise<void>;
      pumpStatistics(): void;
    };
  let reached!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => (reached = resolve)),
    gate = new Promise<void>((resolve) => (release = resolve));
  try {
    await db.defineCollection({
      name: "items",
      fields: { id: { type: "number", primary: true }, value: { type: "number" } },
      indexes: [],
    });
    await db.transaction((tx) => tx.insertDocument("items", { id: 1, value: 10 }));
    vi.spyOn(internals, "yieldMaintenanceTurn").mockImplementation(async () => {
      reached();
      await gate;
    });
    internals.physicalMaintenanceQueue.add("record:items");
    internals.pumpStatistics();
    await started;

    expect(await db.getDocument("items", 1)).toEqual({ value: 10 });
    await db.transaction((tx) => tx.updateDocument("items", 1, { value: 20 }));
    expect(await db.getDocument("items", 1)).toEqual({ value: 20 });
    release();
    await internals.maintenanceTask;
    db.cancelPhysicalMaintenance();
    await internals.maintenanceTask;

    expect(await db.getDocument("items", 1)).toEqual({ value: 20 });
    expect(db.getPhysicalMaintenanceStatus().queuedTasks).toBe(0);
    await db.verifyIntegrity();
  } finally {
    release();
    await db.close();
  }
});

it("reports an automatic storage failure without damaging the published records", async () => {
  const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      physicalStorage: {
        strategy: "adaptive",
        maintenance: { mode: "automatic", expectedRecordReadsPerRecord: 1000 },
      },
    }),
    internals = db as unknown as {
      physicalMaintenanceQueue: Set<string>;
      maintenanceTask?: Promise<void>;
      yieldMaintenanceTurn(): Promise<void>;
      pumpStatistics(): void;
    };
  try {
    await db.defineCollection({
      name: "items",
      fields: { id: { type: "number", primary: true }, value: { type: "number" } },
      indexes: [],
    });
    await db.transaction((tx) => tx.insertDocument("items", { id: 1, value: 10 }));
    vi.spyOn(internals, "yieldMaintenanceTurn").mockResolvedValue();
    vi.spyOn(db, "reorganizePhysicalRecords").mockRejectedValue(
      new StorageError("temporary maintenance fault", "UNAVAILABLE"),
    );
    internals.physicalMaintenanceQueue.add("record:items");
    internals.pumpStatistics();
    await internals.maintenanceTask;
    expect(db.getPhysicalMaintenanceStatus()).toMatchObject({
      state: "idle",
      lastFailure: "StorageError:UNAVAILABLE",
    });
    expect(await db.getDocument("items", 1)).toEqual({ value: 10 });
    await db.verifyIntegrity();
  } finally {
    await expect(db.close()).rejects.toThrow("Deferred query cleanup failed");
  }
});

it("defers oversized index inspection within entry and memory budgets", async () => {
  const storage = new MemoryStorageDriver(),
    db = new DuraxisDatabase({
      storage,
      physicalStorage: {
        strategy: "adaptive",
        indexes: { policy: "fixed", pageBytes: { min: 1024, target: 1024, max: 4096 } },
      },
    });
  try {
    await db.defineCollection({
      name: "items",
      fields: { id: { type: "number", primary: true }, value: { type: "string" } },
      indexes: [],
    });
    await db.transaction(async (tx) => {
      for (let id = 0; id < 200; id++) await tx.insertDocument("items", { id, value: `v${id}` });
    });
    const get = vi.spyOn(storage, "get");
    const tooSmall = await db.reorganizePhysicalIndex({
      authorize: true,
      index: "primary",
      maxEntries: 8,
      maxBytes: 1024 * 1024,
      maxWorkingBytes: 64 * 1024,
    });
    expect(tooSmall).toMatchObject({ changed: false, entries: 0 });
    expect(tooSmall.reason).toContain("working-memory limit");
    expect(get.mock.calls.filter(([key]) => key.includes("/indexes/nodes/")).length).toBe(0);

    get.mockClear();
    const oversized = await db.reorganizePhysicalIndex({
      authorize: true,
      index: "primary",
      maxEntries: 8,
      maxBytes: 1024 * 1024,
      maxWorkingBytes: 16 * 1024 * 1024,
    });
    expect(oversized).toMatchObject({ changed: false, entries: 9 });
    expect(oversized.reason).toContain("exceeds the configured bounded maintenance batch");
    expect(get.mock.calls.filter(([key]) => key.includes("/indexes/nodes/")).length).toBeLessThan(
      12,
    );
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});

it("records codec cost only for committed application writes", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    physicalStorage: { strategy: "adaptive", maintenance: { mode: "automatic" } },
  });
  const observations = () =>
    db.getMetrics().physical?.recordObservations as [string, { writes: number; codecMs: number }][];
  try {
    await db.defineCollection({
      name: "items",
      fields: { id: { type: "number", primary: true }, value: { type: "number" } },
      indexes: [],
    });
    await expect(
      db.transaction(async (tx) => {
        await tx.insertDocument("items", { id: 1, value: 10 });
        throw new Error("abort before commit");
      }),
    ).rejects.toThrow("abort before commit");
    expect(observations().find(([key]) => key.includes("$writes"))).toBeUndefined();
    await db.transaction((tx) => tx.insertDocument("items", { id: 1, value: 10 }));
    const write = observations().find(([key]) => key.includes("$writes"))?.[1];
    expect(write?.writes).toBe(1);
    expect(write?.codecMs).toBeGreaterThan(0);
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});

it("uses per-record reads and observed writes for record-layout amortization", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    physicalStorage: { strategy: "adaptive" },
    optimizer: {
      strategy: "cost-based",
      storageProfile: { ...STORAGE_COST_PROFILES.memory, cpuUnitCost: 0 },
      statistics: { autoAnalyze: false },
    },
  });
  try {
    await db.defineCollection({
      name: "wide",
      fields: {
        id: { type: "number", primary: true },
        small: { type: "number" },
        large: { type: "string" },
      },
      indexes: [],
    });
    await db.transaction((tx) =>
      tx.insertDocument("wide", { id: 1, small: 0, large: "x".repeat(32768) }),
    );
    for (let index = 0; index < 128; index++)
      await db.queryAll({
        collection: "wide",
        where: { type: "comparison", field: "$id", operator: "eq", value: 1 },
        projection: ["small"],
      });
    for (let index = 0; index < 128; index++)
      await db.transaction((tx) => tx.updateDocument("wide", 1, { small: index + 1 }));
    const writeHeavy = await db.reorganizePhysicalRecords("wide", {
      authorize: true,
      expectedReads: 1000,
    });
    expect(writeHeavy.converted).toBe(0);
    expect(writeHeavy.observedWrites).toBeGreaterThan(100);
    expect(writeHeavy.observedCodecMs).toBeGreaterThan(0);
    expect(writeHeavy.candidates.some((candidate) => candidate.estimatedCodecMs > 0)).toBe(true);

    const writeOnly = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      physicalStorage: { strategy: "adaptive" },
    });
    try {
      await writeOnly.defineCollection({
        name: "items",
        fields: { id: { type: "number", primary: true }, value: { type: "number" } },
        indexes: [],
      });
      await writeOnly.transaction(async (tx) => {
        for (let id = 0; id < 128; id++) await tx.insertDocument("items", { id, value: id });
      });
      const noReadEvidence = await writeOnly.reorganizePhysicalRecords("items", {
        authorize: true,
        expectedReads: 1000,
      });
      expect(noReadEvidence.converted).toBe(0);
      expect(noReadEvidence.reason).toContain("insufficient physical workload evidence");
      await writeOnly.verifyIntegrity();
    } finally {
      await writeOnly.close();
    }
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});

it("does not treat the total index horizon as an automatic per-record read forecast", async () => {
  const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      physicalStorage: {
        strategy: "adaptive",
        maintenance: { mode: "automatic", horizonOperations: 100_000 },
      },
    }),
    internals = db as unknown as {
      runPhysicalMaintenanceTask(task: string, signal: AbortSignal): Promise<void>;
    };
  try {
    await db.defineCollection({
      name: "items",
      fields: { id: { type: "number", primary: true }, value: { type: "number" } },
      indexes: [],
    });
    await db.transaction((tx) => tx.insertDocument("items", { id: 1, value: 10 }));
    for (let index = 0; index < 128; index++)
      await db.queryAll({
        collection: "items",
        where: { type: "comparison", field: "$id", operator: "eq", value: 1 },
      });
    await internals.runPhysicalMaintenanceTask("record:items", new AbortController().signal);
    expect(db.getPhysicalMaintenanceStatus().lastDecision).toMatchObject({
      task: "record:items",
      state: "deferred",
      expectedRecordReadsPerRecord: 0,
    });
    expect(await db.getDocument("items", 1)).toEqual({ value: 10 });
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});
