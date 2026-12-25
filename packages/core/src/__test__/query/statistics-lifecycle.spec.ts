import { expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase, type LogicalQuery } from "../../index.js";
import { StorageKeyManager } from "../../security/storage-key-manager.js";
import {
  decodeStatistics,
  encodeStatistics,
} from "../../physical/codecs/json/metadata/statistics-format.js";

const schema = {
  name: "items",
  fields: {
    id: { type: "number", primary: true },
    category: { type: "string", required: true },
    active: { type: "boolean", required: true },
    text: { type: "string", required: true },
  },
  indexes: [
    { name: "category", unique: false, field: "category" },
    { name: "active", unique: false, field: "active" },
  ],
} as const;
const query: LogicalQuery = {
  collection: "items",
  projection: ["text"],
  where: {
    type: "and",
    predicates: [
      { type: "comparison", field: "active", operator: "eq", value: true },
      { type: "comparison", field: "category", operator: "eq", value: "SECRET-rare" },
    ],
  },
};
async function seed(db: DuraxisDatabase, count = 80) {
  await db.defineCollection(schema);
  await db.transaction(async (tx) => {
    for (let id = 0; id < count; id++)
      await tx.insertDocument("items", {
        id,
        category: id % 20 ? "common" : "SECRET-rare",
        active: true,
        text: `text-${id}`,
      });
  });
}

it("omits encrypted fields from analysis and ignores their old statistics on reload", async () => {
  const storage = new MemoryStorageDriver();
  const open = () =>
    new DuraxisDatabase({
      storage,
      encryption: { keys: { personal: Buffer.alloc(32, 1) } },
      optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: true } },
    });
  let db = open();
  try {
    await db.defineCollection({
      ...schema,
      fields: {
        ...schema.fields,
        notes: { type: "string", encrypted: { mode: "randomized" } },
      },
    });
    const catalog = await db.transaction(async (tx) => {
      await tx.insertDocument("items", {
        id: 1,
        category: "common",
        active: true,
        text: "public",
        notes: "private",
      });
      return new Map(tx.getCollectionDefinitions().map((entry) => [entry.name, entry]));
    });
    const stats = await db.analyze("items");
    const names = Object.keys(schema.fields).sort();
    expect(stats.fields.map((field) => field.field).sort()).toEqual(names);
    expect(stats.fields.find((field) => field.field === "category")?.distinctValues).toBe(1);
    const stored = await storage.get(new StorageKeyManager().statisticsKey);
    const [entry] = decodeStatistics(stored!.data, catalog);
    expect(Buffer.from(stored!.data).toString()).not.toContain('"notes"');
    expect(entry!.fields.map((field) => field.field).sort()).toEqual(names);
    const legacy = encodeStatistics([
      {
        ...entry!,
        fields: [
          ...entry!.fields,
          {
            field: "notes",
            averageBytes: 0,
            nullFraction: 0,
            missingFraction: 1,
            distinctValues: 0,
            distinctValuesExact: true,
            valueCounts: [],
          },
        ],
      },
    ]);
    expect(
      decodeStatistics(legacy, catalog)[0]!
        .fields.map((field) => field.field)
        .sort(),
    ).toEqual(names);
    await db.close();
    db = open();
    expect((await db.explain(query)).optimizer?.statistics).toBe("available");
    expect(
      (await db.queryAll({ collection: "items", decrypt: ["notes"] }))[0]!.document.notes,
    ).toBe("private");
  } finally {
    await db.close();
  }
});

it("retains collection statistics across unrelated commits and decays confidence only for relevant changes", async () => {
  const storage = new MemoryStorageDriver();
  const db = new DuraxisDatabase({
    storage,
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false } },
  });
  try {
    await seed(db);
    await db.defineCollection({
      name: "other",
      fields: { id: { type: "number", primary: true } },
      indexes: [],
    });
    await db.analyze("items");
    const original = (await db.explain(query)).optimizer!;
    await db.transaction((tx) => tx.insertDocument("other", { id: 1 }));
    const unrelated = (await db.explain(query)).optimizer!;
    expect(unrelated.statistics).toBe("available");
    expect(unrelated.statisticsConfidence).toBe(original.statisticsConfidence);
    await db.transaction((tx) => tx.updateDocument("items", 1, { category: "SECRET-rare" }));
    const changed = (await db.explain(query)).optimizer!;
    expect(changed.statistics).toBe("available");
    expect(changed.statisticsConfidence).toBeLessThan(original.statisticsConfidence);
    await expect(
      db.transaction(async (tx) => {
        await tx.deleteDocument("items", 2);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect((await db.explain(query)).optimizer?.statisticsConfidence).toBe(
      changed.statisticsConfidence,
    );
  } finally {
    await db.close();
  }
});

it("reuses versioned non-sensitive statistics after reopen without a collection scan", async () => {
  const storage = new MemoryStorageDriver();
  let db = new DuraxisDatabase({
    storage,
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false } },
  });
  try {
    await seed(db);
    await db.analyze("items");
    const stored = await storage.get(new StorageKeyManager().statisticsKey);
    expect(stored).not.toBeNull();
    expect(new TextDecoder().decode(stored!.data)).not.toContain("SECRET-rare");
    await db.close();
    db = new DuraxisDatabase({
      storage,
      optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false } },
    });
    const before = storage.getMetrics();
    expect((await db.explain(query)).optimizer?.statistics).toBe("available");
    expect(storage.getMetrics().reads - before.reads).toBeLessThan(5);
    expect(await db.queryAll(query)).toHaveLength(4);
  } finally {
    await db.close();
  }
});

it("samples weighted random leaves instead of an ordered first-N prefix and labels count estimates", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } },
  });
  try {
    await db.defineCollection(schema);
    await db.transaction(async (tx) => {
      for (let id = 0; id < 512; id++)
        await tx.insertDocument("items", {
          id,
          category: id < 128 ? "red" : "blue",
          active: true,
          text: "small",
        });
    });
    const statistics = await db.analyze("items", {
      mode: "sample",
      maxRecords: 64,
      maxStorageRequests: 256,
      seed: 4321,
    });
    expect(statistics.recordCountExact).toBe(false);
    expect(statistics.sampleSize).toBe(64);
    expect(statistics.recordCount).toBeGreaterThan(256);
    expect(statistics.recordCount).toBeLessThan(1024);
    expect(
      statistics.fields
        .find((f) => f.field === "category")
        ?.valueCounts.map((v) => v.value)
        .sort(),
    ).toEqual(["blue", "red"]);
    expect(statistics.confidence).toBeGreaterThan(0.25);
  } finally {
    await db.close();
  }
});

it("refreshes missing statistics outside planning and drains maintenance during shutdown", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    optimizer: { strategy: "cost-based", statistics: { sampleRecords: 16, maxDurationMs: 2000 } },
  });
  try {
    await seed(db);
    expect((await db.explain(query)).optimizer?.statistics).toBe("missing");
    await db.queryAll(query);
    await expect.poll(() => db.getMetrics().statisticsRefreshes, { timeout: 5000 }).toBe(1);
    expect((await db.explain(query)).optimizer?.statistics).toBe("available");
    expect(db.getOptimizerMaintenanceStatus().analyzingCollections).toBe(0);
  } finally {
    await db.close();
  }
  expect(db.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
});

it("retains useful completed random samples when a request budget is reached", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } },
  });
  try {
    await seed(db, 120);
    const statistics = await db.analyze("items", {
      mode: "sample",
      maxRecords: 64,
      maxStorageRequests: 8,
    });
    expect(statistics.sampleSize).toBeGreaterThan(0);
    expect(statistics.sampleSize).toBeLessThan(64);
    expect(statistics.samplingStopped).toBe("statisticsRequests");
    expect(statistics.recordCountExact).toBe(false);
    expect(statistics.confidence).toBeGreaterThan(0);
    expect(await db.queryAll(query)).toHaveLength(6);
  } finally {
    await db.close();
  }
});

it("degrades a corrupt advisory cache without changing record integrity behavior", async () => {
  const storage = new MemoryStorageDriver();
  let db = new DuraxisDatabase({
    storage,
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false } },
  });
  await seed(db);
  await db.analyze("items");
  await db.close();
  const key = new StorageKeyManager().statisticsKey;
  const previous = await storage.get(key);
  await storage.put(key, Buffer.from("invalid statistics"), {
    condition: { type: "if-version", version: previous!.version },
  });
  db = new DuraxisDatabase({
    storage,
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false } },
  });
  try {
    expect(await db.queryAll(query)).toHaveLength(4);
    expect((await db.explain(query)).optimizer?.statistics).toBe("missing");
    expect(db.getOptimizerMaintenanceStatus().lastFailure).toContain("PersistedStatistics");
  } finally {
    await db.close();
  }
});

it("marks unobserved commits uncertain even when a later local write rebases successfully", async () => {
  const storage = new MemoryStorageDriver();
  const db = new DuraxisDatabase({
    storage,
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } },
  });
  const other = new DuraxisDatabase({ storage });
  try {
    await seed(db);
    await db.analyze("items");
    await other.transaction((tx) => tx.updateDocument("items", 1, { category: "SECRET-rare" }));
    await db.transaction((tx) => tx.updateDocument("items", 2, { active: false }));
    expect((await db.explain(query)).optimizer?.statisticsConfidence).toBeLessThan(0.6);
    expect(await db.queryAll(query)).toHaveLength(5);
  } finally {
    await other.close();
    await db.close();
  }
});
