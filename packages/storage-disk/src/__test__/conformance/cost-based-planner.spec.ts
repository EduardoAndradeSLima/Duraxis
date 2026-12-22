import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { AsyncDiskStorageDriver } from "../../index.js";

it("uses CBO statistics after V1 reopen without persisting estimates or changing record integrity", async () => {
  const directory = await mkdtemp(join(tmpdir(), "duraxis-cbo-"));
  let db = new DuraxisDatabase({ storage: await AsyncDiskStorageDriver.open({ directory }) });
  try {
    await db.defineCollection({
      name: "items",
      fields: {
        id: { type: "number", primary: true },
        active: { type: "boolean", required: true },
        category: { type: "string", required: true },
        payload: { type: "json", required: true },
      },
      indexes: [
        { name: "active", unique: false, field: "active" },
        { name: "category", unique: false, field: "category" },
      ],
    });
    await db.transaction(async (tx) => {
      for (let id = 0; id < 40; id++)
        await tx.insertDocument("items", {
          id,
          active: true,
          category: id === 1 ? "rare" : "common",
          payload: { large: "x".repeat(4096) },
        });
    });
    const query = {
      collection: "items",
      where: {
        type: "and",
        predicates: [
          { type: "comparison", field: "active", operator: "eq", value: true },
          { type: "comparison", field: "category", operator: "eq", value: "rare" },
        ],
      },
      projection: ["category"],
    } as const;
    const expected = await db.queryAll(query);
    await db.close({ closeStorage: true });
    const reopened = await AsyncDiskStorageDriver.open({ directory });
    db = new DuraxisDatabase({
      storage: reopened,
      optimizer: { strategy: "cost-based", storageProfile: "disk" },
    });
    expect((await db.explain(query)).optimizer?.statistics).toBe("missing");
    await db.analyze("items");
    expect((await db.explain(query)).selectedIndexes).toEqual(["category"]);
    expect(await db.queryAll(query)).toEqual(expected);
    expect(await db.verifyHistory()).toBeGreaterThan(0);
    await db.collectGarbage(reopened, {
      dryRun: false,
      exclusiveMaintenance: true,
      olderThanMs: 0,
    });
    expect(await db.queryAll(query)).toEqual(expected);
  } finally {
    await db.close({ closeStorage: true });
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(["rule-based", "cost-based", "shadow"] as const)(
  "keeps mixed encodings equivalent after writer changes with %s planning and native/no-range reads",
  async (strategy) => {
    const directory = await mkdtemp(join(tmpdir(), "duraxis-stabilization-"));
    const storage = await AsyncDiskStorageDriver.open({ directory });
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
      await rm(directory, { recursive: true, force: true });
    }
  },
);
