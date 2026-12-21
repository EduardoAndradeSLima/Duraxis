import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase } from "../../../database/duraxis-database.js";
import { choosePhysicalDesign } from "../../../physical/strategies/adaptive/physical-design-optimizer.js";
import { STORAGE_COST_PROFILES } from "../../../query/planner/optimizer-options.js";
import { createAdaptiveMetadata } from "../../../physical/strategies/adaptive/metadata.js";
import { BinaryCodec } from "../../../physical/codecs/binary/binary-codec.js";
import { createAdaptiveReferences } from "../../../physical/strategies/adaptive/references.js";
import { rootPolicy } from "../../../physical/codecs/binary/policy-format.js";

it("ranks physical policies deterministically, handles evidence and pricing, and separates objectives", () => {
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
