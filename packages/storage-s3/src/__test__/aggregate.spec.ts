import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { S3StorageDriver } from "../index.js";
import { FakeS3, testOptions } from "./fake-s3.js";
beforeEach(() => new FakeS3().install());
afterEach(() => vi.restoreAllMocks());
it("executes covered aggregation and transaction overlays through the actual S3 driver SDK fixture", async () => {
  const storage = new S3StorageDriver(testOptions);
  const db = new DuraxisDatabase({ storage });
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
});
