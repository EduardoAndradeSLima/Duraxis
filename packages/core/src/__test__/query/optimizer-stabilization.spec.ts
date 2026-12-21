import { createPhysicalStorage } from "../../physical/composition/physical-storage-factory.js";
import { expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  DuraxisDatabase,
  ResourceScope,
  type CollectionStatistics,
  type QueryMetrics,
} from "../../index.js";
import { QueryPlanningService } from "../../query/planner/query-planning-service.js";
import {
  decodeStatistics,
  encodeStatistics,
} from "../../physical/codecs/json/metadata/statistics-format.js";
import { collectionSchemaSignature, recordKey } from "../../catalog/collection-schema-model.js";
import { StorageKeyManager } from "../../security/storage-key-manager.js";

const schema = {
  name: "items",
  fields: {
    id: { type: "number", primary: true },
    name: { type: "string" },
    body: { type: "string" },
  },
  indexes: [{ name: "name", field: "name", unique: false }],
} as const;
const catalog = new Map([["items", schema]]);
const base: CollectionStatistics = {
  collection: "items",
  schemaSignature: collectionSchemaSignature(schema)!,
  generation: "base",
  recordCount: 10,
  recordCountExact: true,
  confidence: 0.6,
  analyzedAt: Date.now(),
  sampleSize: 10,
  averageRecordBytes: 100,
  totalRecordBytes: 1000,
  fields: [],
  indexes: [],
};

// Inspect lifecycle statistics independently of execution-hint eligibility.
function capture(
  service: QueryPlanningService,
  generation = "base",
  definition: Parameters<typeof collectionSchemaSignature>[0] = schema,
) {
  return service["capturedStatistics"]({ collection: "items" }, {
    catalog: new Map([["items", definition]]),
    snapshot: { manifest: { transactionId: generation } },
  } as unknown as Parameters<QueryPlanningService["prepareMaterialization"]>[1]);
}

it.each([true, false])(
  "preserves base exactness %s and known accumulated drift across persistence",
  (exact) => {
    const scope = new ResourceScope({ workingBytes: 1000000 });
    const service = planningService(
      { strategy: "cost-based", statistics: { mutationFraction: 1 } },
      scope,
    );
    const reopened = planningService(
      { strategy: "cost-based", statistics: { mutationFraction: 1 } },
      scope,
    );
    try {
      service.setStatistics({ ...base, recordCountExact: exact });
      const mutate = (
        target: QueryPlanningService,
        from: string,
        to: string,
        type: "put" | "delete",
      ) =>
        target.observeCommit(
          from,
          to,
          new Map([
            [
              recordKey("items", 1),
              type === "delete" ? { type } : { type, data: new Uint8Array() },
            ],
          ]),
        );
      mutate(service, "base", "one", "put");
      mutate(service, "one", "two", "put");
      mutate(service, "two", "three", "delete");
      const before = capture(service, "three")!;
      expect(before.mutationCount).toBe(3);
      expect(before.recordCountLowerBound).toBe(exact ? 9 : undefined);
      expect(before.recordCountUpperBound).toBe(exact ? 12 : undefined);
      expect(before.recordCountExact).toBe(false);
      expect(reopened.restore(service.serialize(), catalog, "three")).toBe(1);
      const restored = capture(reopened, "three")!;
      expect(restored.confidence).toBe(before.confidence);
      expect(restored.analyzedGeneration).toBe("base");
      expect(restored.mutationCount).toBe(3);
      expect(restored.revision).toBe(3);
      expect(restored.recordCountLowerBound).toBe(before.recordCountLowerBound);
      mutate(reopened, "three", "four", "put");
      expect(capture(reopened, "four")!.mutationCount).toBe(4);
      expect(reopened.needsRefresh("items")).toBe(true); // effective confidence < .4
      expect(capture(reopened, "base")!.recordCountUpperBound).toBeUndefined();
    } finally {
      service.close();
      reopened.close();
      scope.close();
    }
  },
);

it("clears stale sampled bounds, preserves unrelated commits and marks unknown gaps uncertain", () => {
  const scope = new ResourceScope({ workingBytes: 1000000 });
  const service = planningService({ strategy: "cost-based" }, scope);
  try {
    service.setStatistics({
      ...base,
      recordCountExact: false,
      recordCountLowerBound: 10,
      recordCountUpperBound: 10,
    });
    expect(capture(service)!.recordCountLowerBound).toBeUndefined();
    service.observeCommit("base", "unrelated", new Map(), []);
    expect(capture(service, "unrelated")!.confidence).toBe(base.confidence);
    service.setStatistics(base);
    service.observeCommit("external", "local", new Map());
    expect(capture(service, "local")).toBeUndefined();
    expect(capture(service, "local")).toBeUndefined();
    expect(service.needsRefresh("items")).toBe(true);
    expect(
      capture(service, "local", { ...schema, indexes: [] })?.recordCountUpperBound,
    ).toBeUndefined();
  } finally {
    service.close();
    scope.close();
  }
});

it.each(["json", "segmented"] as const)(
  "restores %s analysis through database close/reopen and accumulates subsequent drift",
  async (recordFormat) => {
    const storage = new MemoryStorageDriver();
    const options = {
      storage,
      recordFormat,
      optimizer: { strategy: "cost-based" as const, statistics: { autoAnalyze: false } },
    };
    let db = new DuraxisDatabase(options);
    const query = { collection: "items", projection: ["body"] };
    try {
      await db.defineCollection(schema);
      await db.transaction(async (tx) => {
        for (let id = 0; id < 10; id++)
          await tx.insertDocument("items", { id, name: "same", body: "body" });
      });
      await db.analyze("items");
      // A second collection's ANALYZE triggers existing amortized persistence after relevant mutations.
      await db.transaction((tx) => tx.updateDocument("items", 1, { name: "changed" }));
      await db.defineCollection({
        name: "other",
        fields: { id: { type: "number", primary: true } },
        indexes: [],
      });
      await db.analyze("other");
      const saved = JSON.parse(
        Buffer.from((await storage.get(new StorageKeyManager().statisticsKey))!.data).toString(),
      );
      const entry = saved.entries.find((s: CollectionStatistics) => s.collection === "items");
      expect(entry.lifecycle.mutations).toBe(1);
      await db.close();
      db = new DuraxisDatabase({
        ...options,
        recordFormat: recordFormat === "json" ? "segmented" : "json",
      });
      const confidence = (await db.explain(query)).optimizer!.statisticsConfidence!;
      expect(confidence).toBeCloseTo(1 / 1.2);
      await db.transaction((tx) => tx.deleteDocument("items", 2));
      expect((await db.explain(query)).optimizer!.statisticsConfidence).toBeCloseTo(1 / 1.4);
      expect(await db.queryAll(query)).toHaveLength(9);
    } finally {
      await db.close();
    }
  },
);

it.each(["json", "segmented", "mixed"] as const)(
  "ranks unknown %s encoding conservatively while execution adapts per record",
  async (encoding) => {
    const storage = new MemoryStorageDriver();
    const optimizer = {
      strategy: "cost-based" as const,
      statistics: { autoAnalyze: false, persist: false },
    };
    let db = new DuraxisDatabase({
      storage,
      optimizer,
      recordFormat: encoding === "segmented" ? "segmented" : "json",
    });
    try {
      await db.defineCollection(schema);
      await db.transaction((tx) =>
        tx.insertDocument("items", { id: 1, name: "same", body: "x".repeat(120000) }),
      );
      if (encoding === "mixed") {
        await db.close();
        db = new DuraxisDatabase({ storage, optimizer, recordFormat: "segmented" });
      }
      await db.transaction((tx) =>
        tx.insertDocument("items", { id: 2, name: "same", body: "x".repeat(120000) }),
      );
      await db.analyze("items");
      const query = {
        collection: "items",
        projection: ["name"],
        orderBy: [{ field: "$id", direction: "ASC" as const }],
      };
      const estimate = (await db.explain(query)).optimizer!.materializationEstimate!;
      expect(estimate.strategy).toBe("adaptive");
      expect(estimate.requestsPerDocument).toBe(1);
      expect(estimate.alternatives.map((a) => a.strategy)).toEqual(["full-document"]);
      let metrics: Readonly<QueryMetrics> | undefined;
      expect(
        await db.queryAll(query, {
          onMetrics: (m) => {
            metrics = m;
          },
        }),
      ).toHaveLength(2);
      expect(metrics!.materializationFallbacks).toBe(0);
      expect(metrics!.fullDocumentReads).toBe(
        encoding === "json" ? 2 : encoding === "mixed" ? 1 : 0,
      );
      expect(metrics!.projectedDocumentReads).toBe(
        encoding === "json" ? 0 : encoding === "mixed" ? 1 : 2,
      );
    } finally {
      await db.close();
    }
  },
);

it.each(["complete", "json", "no-ranges", "policy", "small", "cached"] as const)(
  "does not label normal %s reads as fallbacks",
  async (mode) => {
    const storage = new MemoryStorageDriver();
    const driver =
      mode === "no-ranges"
        ? {
            capabilities: { boundedReads: true },
            get: storage.get.bind(storage),
            put: storage.put.bind(storage),
            delete: storage.delete.bind(storage),
            list: storage.list.bind(storage),
          }
        : storage;
    const db = new DuraxisDatabase({
      storage: driver,
      recordFormat: mode === "json" ? "json" : "segmented",
      optimizer: {
        strategy: "cost-based",
        storageProfile: "s3",
        statistics: { autoAnalyze: false, persist: false },
        materialization: { strategy: mode === "policy" ? "full-document" : "adaptive" },
      },
    });
    try {
      await db.defineCollection(schema);
      await db.transaction((tx) =>
        tx.insertDocument("items", {
          id: 1,
          name: "selected",
          body: "x".repeat(mode === "small" ? 10 : 120000),
        }),
      );
      await db.transaction(async (tx) => {
        if (mode === "cached") await tx.getDocument("items", 1);
        let metrics: Readonly<QueryMetrics> | undefined;
        for await (const _ of tx.query(
          { collection: "items", projection: mode === "complete" ? undefined : ["name"] },
          {
            onMetrics: (m) => {
              metrics = m;
            },
          },
        )) {
          /* drain */
        }
        expect(metrics!.fullDocumentReads).toBe(1);
        expect(metrics!.projectedDocumentReads).toBe(0);
        expect(metrics!.materializationFallbacks).toBe(0);
        expect(metrics!.rangeRequests).toBe(0);
      });
    } finally {
      await db.close();
    }
  },
);

it.each(["fragmented", "contiguous", "coalesced", "economic"] as const)(
  "accounts for cold/warm %s discovery and actual physical ranges",
  async (placement) => {
    const storage = new MemoryStorageDriver();
    // Zero request prices prevent economically justified merging of the large fragmented gap.
    const { STORAGE_COST_PROFILES } = await import("../../query/planner/optimizer-options.js");
    const db = new DuraxisDatabase({
      storage,
      recordFormat: "segmented",
      optimizer: {
        strategy: "cost-based",
        objective: "monetary-cost",
        statistics: { autoAnalyze: false, persist: false },
        materialization: { maxRanges: 1 },
        storageProfile: {
          ...STORAGE_COST_PROFILES.memory,
          requestPriceUsd: placement === "coalesced" ? 0.000001 : 0,
          transferPricePerGbUsd: 1,
          monetaryUnitUsd: 0.000001,
        },
      },
    });
    try {
      await db.defineCollection({
        name: "ranges",
        fields: {
          id: { type: "number", primary: true },
          a: { type: "string" },
          b: { type: "string" },
          c: { type: "string" },
          z: { type: "string" },
        },
        indexes: [],
      });
      await db.transaction((tx) =>
        tx.insertDocument("ranges", {
          id: 1,
          a: "a",
          b: placement === "fragmented" ? "x".repeat(120000) : "gap",
          c: "c",
          z: "x".repeat(120000),
        }),
      );
      const query = {
        collection: "ranges",
        projection:
          placement === "economic" ? ["z"] : placement === "contiguous" ? ["a", "b"] : ["a", "c"],
      };
      const runs: Readonly<QueryMetrics>[] = [];
      for (let i = 0; i < 2; i++)
        await db.queryAll(query, {
          onMetrics: (m) => {
            runs.push(m);
          },
        });
      const fallback = placement === "fragmented" || placement === "economic";
      expect(runs[0]!.directoryReads).toBe(1);
      expect(runs[1]!.directoryCacheHits).toBe(1);
      expect(runs[1]!.directoryReads).toBe(0);
      for (const metrics of runs) {
        expect(metrics.materializationFallbacks).toBe(fallback ? 1 : 0);
        expect(metrics.fullDocumentReads).toBe(fallback ? 1 : 0);
        expect(metrics.projectedDocumentReads).toBe(fallback ? 0 : 1);
      }
      expect(runs[0]!.rangeRequests).toBe(fallback ? 1 : 2);
      expect(runs[1]!.rangeRequests).toBe(fallback ? 0 : 1);
      expect(runs[0]!.projectedPhysicalBytesRead).toBeGreaterThan(
        runs[1]!.projectedPhysicalBytesRead,
      );
      expect(runs[0]!.physicalStorageRequests).toBe(runs[1]!.physicalStorageRequests + 1);
      if (placement === "coalesced") expect(runs[0]!.coalescedBytes).toBeGreaterThan(0);
    } finally {
      await db.close();
    }
  },
);

it("rejects segmented documents under JSON references without restricting raw binary objects", async () => {
  const { PrimaryIndex } = await import("../../indexes/primary/primary-index.js");
  const { encodeSegmentedRecord } =
    await import("../../physical/codecs/segmented/segmented-format.js");
  const storage = new MemoryStorageDriver();
  const keys = new StorageKeyManager();
  const bytes = encodeSegmentedRecord(Buffer.from('{"name":"value"}'));
  const ref = keys.objectKey(bytes);
  await storage.put(ref, bytes, { condition: { type: "if-absent" } });
  const primary = new PrimaryIndex(storage, keys);
  expect(await primary.readObject(ref)).toEqual(bytes);
  await expect(primary.readObject(ref, { document: true })).rejects.toThrow("encoding");
  const binary = new Uint8Array([0, 255, 8]);
  const binaryRef = keys.objectKey(binary);
  await storage.put(binaryRef, binary, { condition: { type: "if-absent" } });
  expect(await primary.readObject(binaryRef)).toEqual(binary);
});

it("keeps empty exact and sampled analyses distinct", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } },
  });
  try {
    await db.defineCollection(schema);
    const exact = await db.analyze("items");
    const sampled = await db.analyze("items", { mode: "sample", maxRecords: 4 });
    const scope = new ResourceScope({ workingBytes: 1000000 });
    const service = planningService({ strategy: "cost-based" }, scope);
    try {
      service.setStatistics(exact);
      expect(capture(service, exact.generation)!.recordCountLowerBound).toBe(0);
      expect(capture(service, exact.generation)!.recordCountUpperBound).toBe(0);
      service.setStatistics(sampled);
      expect(capture(service, sampled.generation)!.recordCountLowerBound).toBeUndefined();
      expect(capture(service, sampled.generation)!.recordCountUpperBound).toBeUndefined();
    } finally {
      service.close();
      scope.close();
    }
    expect(await db.queryAll({ collection: "items" })).toEqual([]);
  } finally {
    await db.close();
  }
});

it("retains unknown gaps through serialization and applies age penalties once after reopen", () => {
  const scope = new ResourceScope({ workingBytes: 1000000 });
  const options = { strategy: "cost-based" as const, statistics: { maxAgeMs: 10000 } };
  const service = planningService(options, scope);
  const reopened = planningService(options, scope);
  try {
    service.setStatistics({ ...base, analyzedAt: Date.now() - 15000 });
    service.observeCommit("unobserved", "current", new Map());
    const before = capture(service, "current")!;
    reopened.restore(service.serialize(), catalog, "current");
    const after = capture(reopened, "current")!;
    expect(before).toBeUndefined();
    expect(after).toBeUndefined();
    expect(JSON.parse(Buffer.from(reopened.serialize()).toString()).entries[0].confidence).toBe(
      JSON.parse(Buffer.from(service.serialize()).toString()).entries[0].confidence,
    );
    expect(reopened.needsRefresh("items")).toBe(true);
    service.setStatistics({ ...base, mutationCount: 2 });
    expect(capture(service)).toBeUndefined();
  } finally {
    service.close();
    reopened.close();
    scope.close();
  }
});

it("rejects incomplete advisory statistics and regenerates current statistics", async () => {
  const scope = new ResourceScope({ workingBytes: 1000000 });
  const service = planningService({ strategy: "cost-based" }, scope);
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false } },
  });
  try {
    service.setStatistics(base);
    const current = JSON.parse(Buffer.from(service.serialize()).toString());
    const { sha256 } = await import("../../integrity/integrity.js");
    for (const field of [
      "lifecycle",
      "analyzedGeneration",
      "mutationCount",
      "revision",
      "analyzedAt",
      "recordCountExact",
    ]) {
      const payload = structuredClone(current);
      delete payload.entries[0][field];
      delete payload.checksum;
      const bytes = Buffer.from(
        JSON.stringify({ ...payload, checksum: sha256(Buffer.from(JSON.stringify(payload))) }),
      );
      expect(decodeStatistics(bytes, catalog)).toEqual([]);
    }
    await db.defineCollection(schema);
    await db.analyze("items");
    expect((await db.explain({ collection: "items" })).optimizer?.statistics).toBe("available");
  } finally {
    service.close();
    scope.close();
    await db.close();
  }
});

it("removes statistics and their reservations, including nonexistent entries", async () => {
  const { StatisticsCatalog } = await import("../../query/statistics/statistics-catalog.js");
  const scope = new ResourceScope({ workingBytes: 1000000 });
  const entries = new StatisticsCatalog(scope);
  entries.set(base);
  expect(scope.metrics().current.workingBytes).toBeGreaterThan(0);
  expect(entries.delete("missing")).toBe(false);
  expect(entries.delete("items")).toBe(true);
  expect(entries.values()).toEqual([]);
  expect(scope.metrics().current.workingBytes ?? 0).toBe(0);
  expect(entries.delete("items")).toBe(false);
  entries.set(base);
  entries.clear();
  scope.close();
});

it("persists only surviving collections after removal and never reuses recreated statistics", async () => {
  const storage = new MemoryStorageDriver();
  const options = {
    storage,
    optimizer: { strategy: "cost-based" as const, statistics: { autoAnalyze: false } },
  };
  let db = new DuraxisDatabase(options);
  try {
    await db.defineCollection(schema);
    await db.defineCollection({ ...schema, name: "other" });
    await db.analyze("items");
    await db.analyze("other");
    await db.transaction(async (tx) => {
      tx.dropCollection("items");
    });
    await db.analyze("other");
    const bytes = (await storage.get(new StorageKeyManager().statisticsKey))!.data;
    expect(
      JSON.parse(Buffer.from(bytes).toString()).entries.map(
        (x: CollectionStatistics) => x.collection,
      ),
    ).toEqual(["other"]);
    await db.close();
    db = new DuraxisDatabase(options);
    expect((await db.explain({ collection: "other" })).optimizer?.statistics).toBe("available");
    await db.defineCollection(schema);
    expect((await db.explain({ collection: "items" })).optimizer?.statistics).toBe("missing");
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});

it.each(["bytes", "requests", "duration"])(
  "discards a %s-interrupted sample before changing weighted distributions",
  async (budget) => {
    const { collectStatistics } = await import("../../query/statistics/statistics-collector.js");
    const resources = new ResourceScope({ workingBytes: 1000000 });
    const metrics = { physicalBytesRead: 0, physicalStorageRequests: 0 };
    let expired = false;
    const { ResourceExhaustedError } = await import("../../resources/resource-manager.js");
    const context = {
      catalog,
      resources,
      metrics,
      snapshot: { manifest: { transactionId: "base" } },
      limits: { maxQueryWorkingBytes: 1000000, maxDocumentDepth: 32, maxQueryDurationMs: 10000 },
      setAnalysisBudget() {},
      assertActive() {
        if (expired) throw new ResourceExhaustedError("statisticsDurationMs", 1000);
      },
      cancel() {},
      async *sampleCollection() {
        yield { row: { id: 1, document: { name: "kept" } }, weight: 10 };
        if (budget === "bytes") metrics.physicalBytesRead = 2000;
        if (budget === "requests") metrics.physicalStorageRequests = 2;
        if (budget === "duration") expired = true;
        yield { row: { id: 2, document: { name: "discarded" } }, weight: 1000 };
      },
    } as unknown as Parameters<typeof collectStatistics>[0];
    try {
      const result = await collectStatistics(context, "items", {
        mode: "sample",
        maxBytes: 1000,
        maxStorageRequests: 1,
      });
      expect(result.sampleSize).toBe(1);
      expect(result.recordCount).toBe(10);
      expect(result.fields.find((x) => x.field === "name")!.valueCounts).toEqual([
        { value: "kept", count: 10 },
      ]);
      expect(metrics.physicalBytesRead).toBe(budget === "bytes" ? 2000 : 0);
    } finally {
      resources.close();
    }
  },
);

it("uses heuristics for incompatible self/multiple JOIN statistics and accepts tracked drift", async () => {
  const { estimateJoinWork } = await import("../../query/planner/join-cost.js");
  const { resolveOptimizerOptions } = await import("../../query/planner/optimizer-options.js");
  const joins = ["one", "two"].map((alias) => ({
    collection: "items",
    alias,
    index: "name",
    keys: [{ source: "$id", target: "name" }],
    type: "left",
    batchSize: 16,
    cacheEntries: 32,
  }));
  const plan = { joins } as unknown as Parameters<typeof estimateJoinWork>[0];
  const cost = (stats?: CollectionStatistics) =>
    estimateJoinWork(plan, 10, {
      catalog,
      generation: "current",
      options: resolveOptimizerOptions({ strategy: "cost-based" }),
      collectionStatistics: new Map(stats ? [["items", stats]] : []),
    } as unknown as Parameters<typeof estimateJoinWork>[2]);
  const valid = { ...base, generation: "current", analyzedGeneration: "base", recordCount: 10000 };
  const heuristic = cost();
  expect(cost(valid).bytes).not.toBe(heuristic.bytes);
  for (const invalid of [
    { ...valid, collection: "other" },
    { ...valid, schemaSignature: "changed indexes" },
    { ...valid, generation: "old snapshot" },
    { ...valid, confidence: 0.1 },
  ])
    expect(cost(invalid)).toEqual(heuristic);
});

it.each([false, true])(
  "does not reinstall analysis after removal by an external runtime: %s",
  async (external) => {
    const storage = new MemoryStorageDriver();
    const db = new DuraxisDatabase({
      storage,
      optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false } },
    });
    const other = external ? new DuraxisDatabase({ storage }) : db;
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const get = storage.get.bind(storage);
    try {
      await db.defineCollection(schema);
      await db.transaction((tx) => tx.insertDocument("items", { id: 1, name: "sample" }));
      let pause = true;
      storage.get = async (key, options) => {
        if (pause && key.includes("/objects/")) {
          pause = false;
          entered();
          await gate;
        }
        return get(key, options);
      };
      const analysis = db.analyze("items");
      await started;
      await other.transaction(async (tx) => {
        tx.dropCollection("items");
      });
      release();
      await analysis;
      await db.defineCollection(schema);
      expect((await db.explain({ collection: "items" })).optimizer?.statistics).toBe("missing");
    } finally {
      release();
      storage.get = get;
      if (external) await other.close();
      await db.close();
    }
  },
);

it("keeps lifecycle keys synchronized through statistics eviction", () => {
  const resources = new ResourceScope({ workingBytes: 1000000 });
  const service = planningService({ strategy: "cost-based", maxStatisticsBytes: 5000 }, resources);
  try {
    for (let i = 0; i < 30; i++) service.setStatistics({ ...base, collection: `c${i}` });
    const serialized = JSON.parse(Buffer.from(service.serialize()).toString());
    expect(serialized.entries.length).toBeLessThan(30);
    expect(serialized.entries.every((entry: { lifecycle?: unknown }) => entry.lifecycle)).toBe(
      true,
    );
  } finally {
    service.close();
    expect(resources.metrics().current.workingBytes ?? 0).toBe(0);
    resources.close();
  }
});

it.each(["cancel", "memory", "integrity", "no-samples", "empty-draw"])(
  "preserves sampled analysis contracts for %s",
  async (fault) => {
    const { collectStatistics } = await import("../../query/statistics/statistics-collector.js");
    const { ResourceExhaustedError } = await import("../../resources/resource-manager.js");
    const resources = new ResourceScope({ workingBytes: 1000000 });
    const controller = new AbortController();
    const context = {
      catalog,
      resources,
      metrics: { physicalBytesRead: 0, physicalStorageRequests: 0 },
      snapshot: { manifest: { transactionId: "base" } },
      limits: { maxQueryWorkingBytes: 1000000, maxDocumentDepth: 32, maxQueryDurationMs: 10000 },
      setAnalysisBudget() {},
      assertActive() {},
      cancel() {},
      async *sampleCollection() {
        if (fault === "no-samples") throw new ResourceExhaustedError("statisticsRequests", 1);
        if (fault === "empty-draw") yield { row: null, weight: 1 };
        yield {
          row: { id: 1, document: { name: "valid" } },
          weight: fault === "empty-draw" ? 20 : 10,
        };
        if (fault === "empty-draw") return;
        if (fault === "integrity") throw new Error("integrity failure");
        if (fault === "cancel") controller.abort(new Error("cancelled"));
        yield { row: { id: 2, document: { name: "x".repeat(1000000) } }, weight: 1000 };
      },
    } as unknown as Parameters<typeof collectStatistics>[0];
    try {
      const result = collectStatistics(context, "items", {
        mode: "sample",
        signal: controller.signal,
      });
      if (fault === "empty-draw") {
        const statistics = await result;
        expect(statistics.recordCount).toBe(10);
        expect(statistics.sampleSize).toBe(1);
      } else await expect(result).rejects.toThrow();
      expect(resources.metrics().current.workingBytes ?? 0).toBe(0);
    } finally {
      resources.close();
    }
  },
);

it("preserves JOIN results when target estimates are rejected", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } },
  });
  try {
    await db.defineCollection(schema);
    await db.defineCollection({ ...schema, name: "targets" });
    await db.transaction(async (tx) => {
      await tx.insertDocument("items", { id: 1, name: "match", body: "root" });
      await tx.insertDocument("targets", { id: 2, name: "match", body: "target" });
    });
    await db.analyze("items");
    const stats = await db.analyze("targets");
    const query = {
      collection: "items",
      alias: "p",
      joins: [
        {
          type: "left" as const,
          collection: "targets",
          alias: "t",
          source: "p",
          keys: [{ source: "name", target: "name" }],
        },
      ],
      projection: ["name", "t.body"],
    };
    const expected = await db.queryAll(query);
    expect(expected).toHaveLength(1);
    for (const invalid of [
      { ...stats, schemaSignature: "removed index" },
      { ...stats, generation: "old" },
      { ...stats, confidence: 0.01 },
    ]) {
      db.setQueryStatistics(invalid);
      expect(await db.queryAll(query)).toEqual(expected);
    }
  } finally {
    await db.close();
  }
});

function planningService(
  options: ConstructorParameters<typeof QueryPlanningService>[0],
  resources: ResourceScope,
) {
  return new QueryPlanningService(
    options,
    resources,
    undefined,
    () => createPhysicalStorage({}).physical.metadata,
  );
}
