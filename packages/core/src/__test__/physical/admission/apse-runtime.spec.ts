import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase } from "../../../database/duraxis-database.js";
import { verifyOfflineRecovery } from "../../../recovery/offline-recovery.js";
import type { DuraxisDatabaseOptions } from "../../../database/duraxis-database.js";

const schema = {
  name: "items",
  fields: {
    id: { type: "string", primary: true },
    n: { type: "number" },
    label: { type: "string", nullable: true },
  },
  indexes: [{ name: "by_n", field: "n", unique: false }],
  allowAdditionalFields: false,
} as const;
it.for(["compact", "grouped", "selective"] as const)(
  "executes %s APSE transactions, indexes, queries and reopen",
  async (policy) => {
    const storage = new MemoryStorageDriver(),
      options = {
        storage,
        physicalStorage: { strategy: "adaptive" as const, records: { policy } },
      };
    let db = new DuraxisDatabase(options);
    try {
      await db.defineCollection(schema);
      await db.transaction(async (tx) => {
        await tx.insertDocument("items", { id: "a", n: 1, label: null });
        expect(await tx.getDocument("items", "a")).toEqual({ n: 1, label: null });
        await tx.insertDocument("items", { id: "b", n: 2, label: "two" });
      });
      expect(await db.getDocument("items", "a")).toEqual({ n: 1, label: null });
      const rows: { id: unknown }[] = [];
      for await (const row of db.query({
        collection: "items",
        where: { type: "comparison", field: "n", operator: "gte", value: 1 },
        orderBy: [{ field: "n", direction: "DESC" }],
        projection: ["label"],
      }))
        rows.push(row);
      expect(rows.map((row) => row.id)).toEqual(["b", "a"]);
      await db.transaction(async (tx) => {
        await tx.updateDocument("items", "a", { n: 3 });
      });
      expect((await db.getDocument("items", "a"))?.n).toBe(3);
      await expect(
        db.transaction(async (tx) => {
          await tx.updateDocument("items", "a", { n: 99 });
          throw Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect((await db.getDocument("items", "a"))?.n).toBe(3);
      await db.close();
      db = new DuraxisDatabase(options);
      expect((await db.getDocument("items", "a"))?.n).toBe(3);
      await db.transaction(async (tx) => {
        await tx.deleteDocument("items", "b");
      });
      expect(await db.getDocument("items", "b")).toBeNull();
      await db.verifyIntegrity();
      await db.close();
      await verifyOfflineRecovery(storage, { physicalStorage: options.physicalStorage });
    } finally {
      await db.close();
    }
  },
);

it.for(["grouped", "selective"] as const)(
  "executes authenticated %s projections, inline nulls and joins through database queries",
  async (policy) => {
    const storage = new MemoryStorageDriver(),
      db = new DuraxisDatabase({
        storage,
        physicalStorage: { strategy: "adaptive", records: { policy } },
        optimizer: {
          strategy: "cost-based",
          statistics: { autoAnalyze: false, persist: false },
          storageProfile: "memory",
        },
      });
    try {
      await db.defineCollection({
        name: "nodes",
        allowAdditionalFields: false,
        fields: {
          ...Object.fromEntries(
            ["a", "b", "c", "d", "e", "f"].map((name) => [name, { type: "number" as const }]),
          ),
          id: { type: "number", primary: true },
          link: { type: "number" },
          name: { type: "string", nullable: true },
          body: { type: "string" },
          unused: { type: "string" },
        },
        indexes: [],
      });
      await db.transaction(async (tx) => {
        await tx.insertDocument("nodes", {
          id: 1,
          a: 1,
          b: 2,
          c: 3,
          d: 4,
          e: 5,
          f: 6,
          link: 2,
          name: null,
          body: "r".repeat(500000),
        });
        await tx.insertDocument("nodes", {
          id: 2,
          a: 1,
          b: 2,
          c: 3,
          d: 4,
          e: 5,
          f: 6,
          link: 1,
          name: "target",
          body: "selected",
          unused: "u".repeat(500000),
        });
      });
      const readRange = storage.getRange.bind(storage),
        range = vi.spyOn(storage, "getRange");
      let projected = 0;
      const result = await db.aggregateAll(
        {
          collection: "nodes",
          alias: "p",
          where: { type: "comparison", field: "p.$id", operator: "eq", value: 1 },
          joins: [
            {
              type: "inner",
              collection: "nodes",
              alias: "c",
              source: "p",
              keys: [{ source: "link", target: "$id" }],
            },
          ],
          relational: {
            select: [
              { type: "field", field: "p.name", alias: "name" },
              { type: "field", field: "c.body", alias: "body" },
            ],
          },
        },
        {
          onMetrics: (metrics) => {
            projected = metrics.projectedDocumentReads;
          },
        },
      );
      expect(result).toEqual([{ name: null, body: "selected" }]);
      expect(projected).toBeGreaterThan(0);
      expect(range.mock.calls.length).toBeGreaterThan(0);
      expect(range.mock.calls.every(([, range]) => range.length > 0)).toBe(true);
      let corrupted = false;
      range.mockImplementation(async (key, requested, options) => {
        const response = await readRange(key, requested, options);
        if (response && key.includes("/objects/")) {
          response.data[0]! ^= 1;
          corrupted = true;
        }
        return response;
      });
      await expect(
        db.queryAll({
          collection: "nodes",
          where: { type: "comparison", field: "$id", operator: "eq", value: 1 },
          projection: ["link"],
        }),
      ).rejects.toThrow(/integrity|digest|authentication/i);
      expect(corrupted).toBe(true);
      expect(db.getMetrics().resources.current.queries ?? 0).toBe(0);
      range.mockRestore();
      await db.verifyIntegrity();
    } finally {
      await db.close();
    }
  },
);

it("does not publish records after layout persistence failure and cleans up cancellation", async () => {
  const storage = new MemoryStorageDriver(),
    db = new DuraxisDatabase({ storage, physicalStorage: { strategy: "adaptive" } });
  const put = storage.put.bind(storage),
    spy = vi.spyOn(storage, "put").mockImplementation((key, bytes, options) => {
      if (key.includes("/layouts/")) throw Error("layout unavailable");
      return put(key, bytes, options);
    });
  try {
    await expect(db.defineCollection(schema)).rejects.toThrow("layout unavailable");
    spy.mockRestore();
    expect(await db.getCollectionDefinitions()).toEqual([]);
    await db.defineCollection(schema);
    const controller = new AbortController();
    controller.abort(Error("cancel query"));
    await expect(
      db.queryAll({ collection: "items" }, { signal: controller.signal }),
    ).rejects.toThrow("cancel query");
    await db.transaction((tx) => tx.insertDocument("items", { id: "safe", n: 1 }));
    await db.verifyIntegrity();
  } finally {
    spy.mockRestore();
    await db.close();
  }
  expect(db.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
});

it("matches CPSE JSON and segmented behavior across filters, aggregates, pagination and pending writes", async () => {
  const outcomes: unknown[] = [];
  const modes: Omit<DuraxisDatabaseOptions, "storage">[] = [
    {},
    { recordFormat: "segmented" },
    ...(["compact", "grouped", "selective"] as const).map((policy) => ({
      physicalStorage: { strategy: "adaptive" as const, records: { policy } },
    })),
  ];
  for (const mode of modes) {
    const db = new DuraxisDatabase({ storage: new MemoryStorageDriver(), ...mode });
    try {
      await db.defineCollection(schema);
      const pending = await db.transaction(async (tx) => {
        for (let i = 0; i < 7; i++)
          await tx.insertDocument("items", {
            id: String(i),
            n: i,
            ...(i % 2 ? { label: "é😀" } : {}),
          });
        const rows = [];
        for await (const row of tx.query({
          collection: "items",
          orderBy: [{ field: "n", direction: "DESC" }],
          limit: 2,
        }))
          rows.push(row);
        return rows;
      });
      const filtered = await db.queryAll({
        collection: "items",
        where: { type: "comparison", field: "n", operator: "gte", value: 3 },
        projection: ["label"],
        orderBy: [{ field: "n", direction: "DESC" }],
      });
      const aggregate = await db.aggregateAll({
        collection: "items",
        relational: {
          select: [
            { type: "aggregate", function: "sum", field: "n", alias: "sum" },
            { type: "aggregate", function: "count", field: "*", alias: "count" },
          ],
        },
      });
      const ids: unknown[] = [];
      let cursor: string | undefined;
      do {
        const page = await db.queryPage({
          collection: "items",
          orderBy: [{ field: "n", direction: "ASC" }],
          projection: ["label"],
          limit: 2,
          cursor,
        });
        ids.push(...page.rows.map((row) => row.id));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      outcomes.push({ pending, filtered, aggregate, ids });
      expect((await db.analyze("items", { persist: true })).recordCount).toBe(7);
      await db.verifyIntegrity();
    } finally {
      await db.close();
    }
  }
  for (const outcome of outcomes.slice(1)) expect(outcome).toEqual(outcomes[0]);
});
