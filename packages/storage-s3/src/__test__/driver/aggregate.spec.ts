import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { S3StorageDriver } from "../../index.js";
import { FakeS3, testOptions } from "./fake-s3.js";
beforeEach(() => new FakeS3().install());
afterEach(() => vi.restoreAllMocks());
it.each(["rule-based", "cost-based"] as const)(
  "executes covered aggregation and transaction overlays through the S3 SDK fixture with %s planning",
  async (strategy) => {
    const storage = new S3StorageDriver(testOptions);
    const db = new DuraxisDatabase({ storage, optimizer: { strategy, storageProfile: "s3" } });
    try {
      await db.defineCollection({
        name: "items",
        fields: {
          id: { type: "string", primary: true },
          category: { type: "string", required: true },
          value: { type: "number", required: true },
        },
        indexes: [
          {
            name: "category_value",
            unique: false,
            fields: [
              { field: "category", order: "ASC" },
              { field: "value", order: "DESC" },
            ],
          },
        ],
      });
      await db.transaction(async (tx) => {
        await tx.upsertDocument("items", { id: "a", category: "x", value: 2 });
        await tx.upsertDocument("items", { id: "b", category: "x", value: 4 });
      });
      const query = {
        collection: "items",
        relational: {
          select: [
            { type: "field", field: "category", alias: "category" },
            { type: "aggregate", function: "sum", field: "value", alias: "sum" },
            { type: "aggregate", function: "avg", field: "value", alias: "avg" },
          ],
          groupBy: ["category"],
        },
      } as const;
      if (strategy === "cost-based") {
        await db.analyze("items");
        expect((await db.explain(query)).optimizer?.effectiveStrategy).toBe("cost-based");
      }
      expect(
        await db.aggregateAll(query, { onMetrics: (m) => expect(m.documentsRetrieved).toBe(0) }),
      ).toEqual([{ category: "x", sum: 6, avg: 3 }]);
      await expect(
        db.transaction(async (tx) => {
          await tx.upsertDocument("items", { id: "a", category: "y", value: 8 });
          await tx.deleteDocument("items", "b");
          expect(await tx.aggregateAll(query)).toEqual([{ category: "y", sum: 8, avg: 8 }]);
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(await db.aggregateAll(query)).toEqual([{ category: "x", sum: 6, avg: 3 }]);
    } finally {
      await db.close({ closeStorage: true });
    }
  },
);

it.each(["rule-based", "cost-based", "shadow"] as const)(
  "keeps mixed encodings equivalent after writer changes with %s planning and native/no-range reads",
  async (strategy) => {
    const storage = new S3StorageDriver(testOptions);
    let db: DuraxisDatabase | undefined;
    try {
      for (const native of [true, false]) {
        const driver = native
          ? storage
          : {
              capabilities: { boundedReads: true },
              get: storage.get.bind(storage),
              put: storage.put.bind(storage),
              delete: storage.delete.bind(storage),
              list: storage.list.bind(storage),
            };
        const options = {
          storage: driver,
          namespace: `matrix-${native}`,
          optimizer: { strategy, statistics: { autoAnalyze: false } },
        };
        db = new DuraxisDatabase(options);
        await db.defineCollection({
          name: "mixed",
          fields: {
            id: { type: "number", primary: true },
            group: { type: "number" },
            body: { type: "string" },
          },
          indexes: [{ name: "group", field: "group", unique: false }],
        });
        const query = {
          collection: "mixed",
          projection: ["body"],
          where: { type: "comparison", field: "group", operator: "eq", value: 1 },
          orderBy: [{ field: "$id", direction: "ASC" }],
        } as const;
        await db.transaction((tx) => tx.insertDocument("mixed", { id: 1, group: 1, body: "json" }));
        expect(await db.queryAll(query)).toEqual([{ id: 1, document: { body: "json" } }]);
        await db.close();
        db = new DuraxisDatabase({ ...options, recordFormat: "segmented" });
        await db.transaction((tx) =>
          tx.insertDocument("mixed", { id: 2, group: 1, body: "s".repeat(100000) }),
        );
        await db.analyze("mixed");
        const expected = [
          { id: 1, document: { body: "json" } },
          { id: 2, document: { body: "s".repeat(100000) } },
        ];
        expect(await db.queryAll(query)).toEqual(expected);
        expect(await db.queryAll(query)).toEqual(expected);
        await db.analyze("mixed", { mode: "sample", maxRecords: 4 });
        expect(await db.queryAll(query)).toEqual(expected);
        await db.close();
        db = new DuraxisDatabase({ ...options, recordFormat: "json" });
        expect(await db.queryAll(query)).toEqual(expected);
        await expect(
          db.transaction(async (tx) => {
            await tx.updateDocument("mixed", 1, { body: "pending" });
            const rows = [];
            for await (const row of tx.query(query)) rows.push(row);
            expect(rows[0]).toEqual({ id: 1, document: { body: "pending" } });
            throw new Error("rollback matrix");
          }),
        ).rejects.toThrow("rollback matrix");
        expect(await db.queryAll(query)).toEqual(expected);
        expect((await db.verifyIntegrity()).objects).toBeGreaterThan(0);
        await db.close();
      }
    } finally {
      await db?.close();
      await storage.close();
    }
  },
);
