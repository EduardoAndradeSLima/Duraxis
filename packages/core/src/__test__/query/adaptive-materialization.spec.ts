import { expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase, ReferenceQueryExecutor, type LogicalQuery } from "../../index.js";
import { decodeManifest } from "../physical-fixtures.js";
import { STORAGE_COST_PROFILES } from "../../query/planner/optimizer-options.js";
import { StorageKeyManager } from "../../security/storage-key-manager.js";
import { recordKey } from "../../catalog/collection-schema-model.js";
import { materializationCost } from "../../query/planner/materialization-cost.js";

it("costs decoded values, metadata discovery and authenticated group amplification independently", () => {
  const profile = STORAGE_COST_PROFILES.memory;
  const field = materializationCost("projected-record", 2, 256, profile, "balanced", false, {
    decodedBytes: 8,
    authenticatedBytes: 256,
    metadataBytes: 128,
    authenticationRanges: 2,
  });
  const group = materializationCost("projected-record", 2, 32768, profile, "balanced", false, {
    decodedBytes: 8,
    authenticatedBytes: 32768,
    metadataBytes: 128,
    authenticationRanges: 2,
  });
  const cached = materializationCost("projected-record", 1, 128, profile, "balanced", false, {
    decodedBytes: 8,
    authenticatedBytes: 128,
    authenticationRanges: 1,
  });
  expect(group.totalCost).toBeGreaterThan(field.totalCost);
  expect(group.cpuWork).toBeGreaterThan(field.cpuWork);
  expect(group.decodedBytes).toBe(field.decodedBytes);
  expect(cached.totalCost).toBeLessThan(field.totalCost);
  expect(() =>
    materializationCost("projected-record", 1, 1, profile, "balanced", false, {
      authenticatedBytes: -1,
    }),
  ).toThrow();
});

const schema = {
  name: "items",
  fields: {
    id: { type: "string", primary: true },
    name: { type: "string", required: true },
    body: { type: "string", required: true },
    extra: { type: "json", nullable: true },
  },
  indexes: [],
} as const;
const primary: LogicalQuery = {
  collection: "items",
  where: { type: "comparison", field: "$id", operator: "eq", value: "a" },
  projection: ["name"],
};

it("preserves configured JSON encoding when a publication retry observes segmented writes", async () => {
  const storage = new MemoryStorageDriver();
  const put = storage.put.bind(storage);
  const otherStorage = {
    capabilities: storage.capabilities,
    get: storage.get.bind(storage),
    put,
    delete: storage.delete.bind(storage),
    list: storage.list.bind(storage),
  };
  const legacy = new DuraxisDatabase({ storage });
  const segmented = new DuraxisDatabase({ storage: otherStorage, recordFormat: "segmented" });
  try {
    await legacy.defineCollection(schema);
    await legacy.transaction(async (tx) => {
      for (const id of ["a", "b"])
        await tx.insertDocument("items", { id, name: "original", body: "stored" });
    });
    let interleave = true;
    storage.put = async (key, data, options) => {
      const result = await put(key, data, options);
      if (interleave && key.startsWith(new StorageKeyManager().objectPrefix)) {
        interleave = false;
        await segmented.transaction((tx) => tx.updateDocument("items", "a", { name: "admitted" }));
      }
      return result;
    };
    await legacy.transaction((tx) => tx.updateDocument("items", "b", { name: "rebased" }));
    expect(interleave).toBe(false);
    const stored = await legacy.snapshot((reader) => reader.get(recordKey("items", "b")));
    expect(JSON.parse(Buffer.from(stored!).toString()).name).toBe("rebased");
    expect((await legacy.getDocument("items", "a"))?.name).toBe("admitted");
    expect((await legacy.getDocument("items", "b"))?.name).toBe("rebased");
  } finally {
    storage.put = put;
    await segmented.close();
    await legacy.close();
  }
});

it("physically fetches and authenticates narrow fields of a large segmented primary lookup", async () => {
  const storage = new MemoryStorageDriver();
  const db = new DuraxisDatabase({
    storage,
    recordFormat: "segmented",
    optimizer: { strategy: "cost-based" },
  });
  try {
    await db.defineCollection(schema);
    await db.transaction((tx) =>
      tx.insertDocument("items", {
        id: "a",
        name: "selected",
        body: "x".repeat(500000),
        extra: null,
      }),
    );
    const keys = new StorageKeyManager();
    const head = await storage.get(keys.manifestKey);
    expect(decodeManifest(head!.data).format).toBe(1);
    const before = storage.getMetrics();
    expect(await db.queryAll(primary)).toEqual([{ id: "a", document: { name: "selected" } }]);
    expect(storage.getMetrics().bytesRead - before.bytesRead).toBeLessThan(16000);
    const supplied = (await db.explain(primary)).plan;
    const suppliedBefore = storage.getMetrics().bytesRead;
    const suppliedRows = [];
    for await (const row of db.executePlan(primary, supplied)) suppliedRows.push(row);
    expect(suppliedRows).toEqual([{ id: "a", document: { name: "selected" } }]);
    expect(storage.getMetrics().bytesRead - suppliedBefore).toBeLessThan(16000);
    const document = await db.getDocument("items", "a");
    expect(document).toEqual({ name: "selected", body: "x".repeat(500000), extra: null });
    await db.transaction(async (tx) => {
      const context = tx.createQueryContext();
      const expected = [];
      try {
        for await (const row of new ReferenceQueryExecutor().execute(context, primary))
          expected.push(row);
      } finally {
        context.close();
      }
      const actual = [];
      for await (const row of tx.query(primary)) actual.push(row);
      expect(actual).toEqual(expected);
    });
  } finally {
    await db.close();
  }
});

it("intentionally performs one complete object read for a small projected remote-cost record", async () => {
  const storage = new MemoryStorageDriver();
  const db = new DuraxisDatabase({
    storage,
    recordFormat: "segmented",
    optimizer: { strategy: "cost-based", storageProfile: "s3" },
  });
  try {
    await db.defineCollection(schema);
    await db.transaction((tx) =>
      tx.insertDocument("items", { id: "a", name: "selected", body: "short" }),
    );
    const before = storage.getMetrics();
    expect(await db.queryAll(primary)).toEqual([{ id: "a", document: { name: "selected" } }]);
    const projected = storage.getMetrics().reads - before.reads;
    const fullBefore = storage.getMetrics();
    await db.queryAll({ ...primary, projection: undefined });
    expect(projected).toBe(storage.getMetrics().reads - fullBefore.reads);
  } finally {
    await db.close();
  }
});

it("keeps V1 JSON records and custom drivers without ranges readable", async () => {
  const storage = new MemoryStorageDriver();
  const driver = {
    capabilities: { boundedReads: true },
    get: storage.get.bind(storage),
    put: storage.put.bind(storage),
    delete: storage.delete.bind(storage),
    list: storage.list.bind(storage),
  };
  const db = new DuraxisDatabase({
    storage: driver,
    recordFormat: "segmented",
    optimizer: { strategy: "cost-based" },
  });
  try {
    await db.defineCollection(schema);
    await db.transaction((tx) =>
      tx.insertDocument("items", { id: "a", name: "selected", body: "x".repeat(100000) }),
    );
    expect(await db.queryAll(primary)).toEqual([{ id: "a", document: { name: "selected" } }]);
  } finally {
    await db.close();
  }
});

it("uses explicitly configured request and transfer prices for physical retrieval", async () => {
  const storage = new MemoryStorageDriver();
  const options = { storage, recordFormat: "segmented" as const };
  let db = new DuraxisDatabase({
    ...options,
    optimizer: {
      strategy: "cost-based",
      objective: "monetary-cost",
      statistics: { autoAnalyze: false, persist: false },
      storageProfile: {
        ...STORAGE_COST_PROFILES.s3,
        requestPriceUsd: 1,
        transferPricePerGbUsd: 0,
        monetaryUnitUsd: 1,
      },
    },
  });
  try {
    await db.defineCollection(schema);
    await db.transaction((tx) =>
      tx.insertDocument("items", { id: "a", name: "selected", body: "x".repeat(500000) }),
    );
    let complete = 0,
      projected = 0;
    await db.queryAll(primary, {
      onMetrics: (m) => {
        complete = m.fullDocumentReads;
        projected = m.projectedDocumentReads;
      },
    });
    expect(complete).toBe(1);
    expect(projected).toBe(0);
    await db.close();
    db = new DuraxisDatabase({
      ...options,
      optimizer: {
        strategy: "cost-based",
        objective: "monetary-cost",
        statistics: { autoAnalyze: false, persist: false },
        storageProfile: {
          ...STORAGE_COST_PROFILES.s3,
          requestPriceUsd: 0,
          transferPricePerGbUsd: 1,
          monetaryUnitUsd: 1,
        },
      },
    });
    await db.queryAll(primary, {
      onMetrics: (m) => {
        complete = m.fullDocumentReads;
        projected = m.projectedDocumentReads;
      },
    });
    expect(complete).toBe(0);
    expect(projected).toBe(1);
  } finally {
    await db.close();
  }
});

it("reports the complete materialization actually executed in shadow mode", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    recordFormat: "segmented",
    optimizer: { strategy: "shadow", statistics: { autoAnalyze: false, persist: false } },
  });
  try {
    await db.defineCollection(schema);
    await db.transaction((tx) =>
      tx.insertDocument("items", { id: "a", name: "selected", body: "x".repeat(500000) }),
    );
    await db.analyze("items");
    const query: LogicalQuery = {
      collection: "items",
      where: { type: "comparison", field: "name", operator: "gte", value: "" },
      projection: ["name"],
    };
    expect((await db.explain(query)).optimizer?.materialization).toBe("full-document");
    let ranges = -1;
    expect(
      await db.queryAll(query, {
        onMetrics: (m) => {
          ranges = m.rangeRequests;
        },
      }),
    ).toEqual([{ id: "a", document: { name: "selected" } }]);
    expect(ranges).toBe(0);
  } finally {
    await db.close();
  }
});

it("keeps primary identity in the row when an entity covering index includes the primary column", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } },
  });
  try {
    await db.defineCollection({
      ...schema,
      indexes: [
        {
          name: "name_id",
          unique: false,
          fields: [
            { field: "name", order: "ASC" },
            { field: "id", order: "ASC" },
          ],
        },
      ],
    });
    await db.transaction((tx) =>
      tx.insertDocument("items", { id: "a", name: "selected", body: "stored" }),
    );
    const query: LogicalQuery = {
      collection: "items",
      projection: ["id", "name"],
      where: { type: "comparison", field: "name", operator: "eq", value: "selected" },
    };
    expect(await db.queryAll(query)).toEqual([{ id: "a", document: { name: "selected" } }]);
  } finally {
    await db.close();
  }
});

it("validates supplied entity coverage and access policies against the actual logical query", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } },
  });
  const collect = async (source: AsyncIterable<unknown>) => {
    const rows = [];
    for await (const row of source) rows.push(row);
    return rows;
  };
  try {
    await db.defineCollection({
      ...schema,
      indexes: [{ name: "name", field: "name", unique: false }],
    });
    await db.transaction((tx) =>
      tx.insertDocument("items", { id: "a", name: "selected", body: "stored" }),
    );
    const query: LogicalQuery = {
      collection: "items",
      projection: ["name"],
      where: { type: "comparison", field: "name", operator: "eq", value: "selected" },
    };
    const plan = (await db.explain(query)).plan;
    expect(plan.access.indexOnly).toBe(true);
    await expect(
      collect(
        db.executePlan(
          {
            ...query,
            where: { type: "comparison", field: "body", operator: "eq", value: "stored" },
          },
          plan,
        ),
      ),
    ).rejects.toThrow("coverage");
    const unrestricted = {
      ...plan,
      accessPolicy: undefined,
      indexOnly: false,
      access: {
        type: "collection-scan" as const,
        collection: "items",
        producedOrdering: [],
        deterministicOrdering: true,
      },
    };
    await expect(
      collect(db.executePlan({ ...query, accessPolicy: "require-index" }, unrestricted)),
    ).rejects.toThrow();
  } finally {
    await db.close();
  }
});

it("prefers an already verified complete cache and retains an old snapshot across a concurrent update", async () => {
  const storage = new MemoryStorageDriver();
  const db = new DuraxisDatabase({
    storage,
    recordFormat: "segmented",
    optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } },
  });
  try {
    await db.defineCollection(schema);
    await db.transaction((tx) =>
      tx.insertDocument("items", { id: "a", name: "old", body: "x".repeat(500000) }),
    );
    await db.transaction(async (tx) => {
      await tx.getDocument("items", "a");
      const before = storage.getMetrics().bytesRead;
      const rows = [];
      let reason = "";
      for await (const row of tx.query(primary, {
        onMetrics: (m) => {
          reason = m.lastMaterializationReason;
        },
      }))
        rows.push(row);
      expect(rows).toEqual([{ id: "a", document: { name: "old" } }]);
      expect(reason).toBe("verified complete record already cached");
      expect(storage.getMetrics().bytesRead).toBe(before);
    });
    await db.transaction(async (tx) => {
      await db.transaction((other) => other.updateDocument("items", "a", { name: "new" }));
      const rows = [];
      for await (const row of tx.query(primary)) rows.push(row);
      expect(rows).toEqual([{ id: "a", document: { name: "old" } }]);
    });
    expect(await db.queryAll(primary)).toEqual([{ id: "a", document: { name: "new" } }]);
  } finally {
    await db.close();
  }
});
