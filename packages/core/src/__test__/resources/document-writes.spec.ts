import { describe, expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  DuraxisDatabase,
  TransactionConflictError,
  type CollectionDefinition,
} from "../../index.js";

const initial = new Date("2026-01-01T00:00:00.000Z");
const schema: CollectionDefinition = {
  name: "products",
  allowAdditionalFields: false,
  fields: {
    product_id: { type: "number", primary: true, generated: "increment" },
    name: { type: "string", required: true },
    stock: { type: "number", required: true, default: 0 },
    active: { type: "boolean", default: true },
    label: { type: "string", default: "default" },
    optional: { type: "string", nullable: true, default: null },
    reference: { type: "string", generated: "uuidv7", immutable: true, unique: true },
    uuid: { type: "string", generated: "uuid" },
    serial: { type: "number", generated: "increment", unique: true },
    created: { type: "date", default: { kind: "now" }, immutable: true },
    updated: { type: "date", default: { kind: "now" }, onUpdate: { kind: "now" } },
  },
  indexes: [],
};
async function fixture() {
  const storage = new MemoryStorageDriver();
  let time = initial;
  const db = new DuraxisDatabase({ storage, clock: () => time });
  await db.defineCollection(schema);
  return {
    storage,
    db,
    tick: () => {
      time = new Date(time.getTime() + 1000);
    },
  };
}

describe("public transactional document generation", () => {
  it("generates final values, preserves explicit falsy values, merges updates and avoids no-op commits", async () => {
    const { db, storage, tick } = await fixture();
    const input = { name: "Notebook", active: false, stock: 0, label: "", optional: null };
    const first = await db.transaction((tx) => tx.insertDocument("products", input));
    expect(input).toEqual({ name: "Notebook", active: false, stock: 0, label: "", optional: null });
    expect(first.id).toBe(1);
    expect(first.document).toMatchObject({
      ...input,
      serial: 1,
      created: initial.toISOString(),
      updated: initial.toISOString(),
    });
    expect(first.document).not.toHaveProperty("product_id");
    expect(first.document.uuid).toMatch(/^[\da-f-]{14}4[\da-f]{3}-[89ab]/);
    expect(first.document.reference).toMatch(/^[\da-f-]{14}7[\da-f]{3}-[89ab]/);
    expect(
      parseInt((first.document.reference as string).replaceAll("-", "").slice(0, 12), 16),
    ).toBe(initial.getTime());
    const before = await storage.get("__duraxis/v1/manifest");
    tick();
    const noop = await db.transaction((tx) =>
      tx.updateDocument("products", 1, {
        name: "Notebook",
        stock: undefined,
        updated: new Date(0),
      }),
    );
    expect(noop).toEqual(first);
    expect((await storage.get("__duraxis/v1/manifest"))?.version).toBe(before?.version);
    const updated = await db.transaction((tx) =>
      tx.upsertDocument("products", { product_id: 1, name: "Updated" }),
    );
    expect(updated.document).toMatchObject({
      ...first.document,
      name: "Updated",
      updated: "2026-01-01T00:00:01.000Z",
    });
    await expect(
      db.transaction((tx) => tx.updateDocument("products", 1, { created: new Date(0) })),
    ).rejects.toThrow("Immutable");
    await expect(
      db.transaction((tx) => tx.updateDocument("products", 1, { product_id: 2 })),
    ).rejects.toThrow();
    await expect(db.transaction((tx) => tx.updateDocument("products", 2, {}))).rejects.toThrow(
      "not found",
    );
    await expect(
      db.transaction((tx) => tx.insertDocument("products", { product_id: 1, name: "duplicate" })),
    ).rejects.toThrow("already exists");
    await db.verifyIntegrity();
  });

  it("serializes Promise.all allocations, rolls back failed writes, persists counters and protects metadata", async () => {
    const { db, storage } = await fixture();
    await db.transaction(async (tx) => {
      await expect(tx.insertDocument("products", {})).rejects.toThrow("name");
      await expect(tx.getMetadata("sequences")).rejects.toThrow();
      expect(() => tx.putMetadata("sequences", new Uint8Array())).toThrow();
      const rows = await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          tx.insertDocument("products", { name: String(index) }),
        ),
      );
      expect(rows.map((row) => row.id)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(rows.map((row) => row.document.serial)).toEqual([1, 2, 3, 4, 5, 6]);
    });
    await expect(
      db.transaction(async (tx) => {
        await tx.insertDocument("products", { name: "rollback" });
        throw Error("abort");
      }),
    ).rejects.toThrow("abort");
    await db.transaction((tx) =>
      tx.insertDocument("products", { product_id: 100, serial: 50, name: "explicit" }),
    );
    await db.transaction((tx) => tx.deleteDocument("products", 100));
    await db.collectGarbage(storage, { dryRun: true, olderThanMs: 0 });
    await db.close();
    const reopened = new DuraxisDatabase({ storage });
    const row = await reopened.transaction((tx) =>
      tx.insertDocument("products", { name: "reopened" }),
    );
    expect(row.id).toBe(101);
    expect(row.document.serial).toBe(51);
    await reopened.transaction((tx) => tx.dropCollection("products"));
    await reopened.defineCollection(schema);
    expect(
      (await reopened.transaction((tx) => tx.insertDocument("products", { name: "recreated" }))).id,
    ).toBe(102);
    await reopened.verifyIntegrity();
  });

  it("conflicts concurrent instances without publishing duplicate allocations", async () => {
    const { db, storage } = await fixture();
    const other = new DuraxisDatabase({ storage });
    let release!: () => void;
    let ready!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const pending = db.transaction(async (tx) => {
      await tx.insertDocument("products", { name: "first" });
      ready();
      await gate;
    });
    await started;
    expect(
      (await other.transaction((tx) => tx.insertDocument("products", { name: "winner" }))).id,
    ).toBe(1);
    release();
    await expect(pending).rejects.toBeInstanceOf(TransactionConflictError);
    expect((await db.transaction((tx) => tx.insertDocument("products", { name: "next" }))).id).toBe(
      2,
    );
  });

  it("rejects overflow and invalid UUIDs without advancing any sequence", async () => {
    const { db } = await fixture();
    await db.transaction(async (tx) => {
      await expect(tx.insertDocument("products", { name: "bad", uuid: "invalid" })).rejects.toThrow(
        "uuid",
      );
      const valid = await tx.insertDocument("products", { name: "valid" });
      expect(valid.id).toBe(1);
      await tx.insertDocument("products", { product_id: Number.MAX_SAFE_INTEGER, name: "last" });
      await expect(tx.insertDocument("products", { name: "overflow" })).rejects.toThrow("overflow");
    });
    expect(await db.getDocument("products", Number.MAX_SAFE_INTEGER)).toMatchObject({
      name: "last",
    });
  });

  it("treats primary keys as own input properties even when their names occur on Object.prototype", async () => {
    const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    await db.defineCollection({
      name: "special",
      fields: { toString: { type: "number", primary: true, generated: "increment" } as const },
      indexes: [],
    });
    expect((await db.transaction((tx) => tx.upsertDocument("special", {}))).id).toBe(1);
  });

  it("isolates sequence state by namespace, collection and column", async () => {
    const storage = new MemoryStorageDriver();
    const first = new DuraxisDatabase({ storage, namespace: "first" });
    const second = new DuraxisDatabase({ storage, namespace: "second" });
    await first.defineCollections([schema, { ...schema, name: "orders" }]);
    await second.defineCollection(schema);
    expect(
      (await first.transaction((tx) => tx.insertDocument("products", { name: "one" }))).id,
    ).toBe(1);
    expect(
      (await first.transaction((tx) => tx.insertDocument("products", { name: "two" }))).id,
    ).toBe(2);
    expect((await first.transaction((tx) => tx.insertDocument("orders", { name: "one" }))).id).toBe(
      1,
    );
    expect(
      (await second.transaction((tx) => tx.insertDocument("products", { name: "one" }))).id,
    ).toBe(1);
    await first.transaction((tx) => tx.updateDocument("products", 1, { serial: 100 }));
    expect(
      (await first.transaction((tx) => tx.insertDocument("products", { name: "next" }))).document
        .serial,
    ).toBe(101);
  });

  it("accepts explicit timestamps at insertion, preserves defaults on update and rejects accessors", async () => {
    const { db, tick } = await fixture();
    const supplied = new Date("2000-01-01T00:00:00.000Z");
    const row = await db.transaction((tx) =>
      tx.insertDocument("products", {
        name: "old",
        created: supplied,
        updated: supplied,
        active: undefined,
      }),
    );
    expect(row.document).toMatchObject({
      created: supplied.toISOString(),
      updated: supplied.toISOString(),
      active: true,
    });
    tick();
    const next = await db.transaction((tx) =>
      tx.updateDocument("products", row.id, { name: "new", updated: supplied, stock: undefined }),
    );
    expect(next.document).toMatchObject({
      created: supplied.toISOString(),
      updated: "2026-01-01T00:00:01.000Z",
      stock: 0,
    });
    let evaluated = false;
    await expect(
      db.transaction((tx) =>
        tx.upsertDocument("products", {
          get product_id() {
            evaluated = true;
            return 1;
          },
          name: "bad",
        }),
      ),
    ).rejects.toThrow("accessors");
    expect(evaluated).toBe(false);
    await expect(
      db.transaction((tx) => tx.insertDocument("products", { name: "bad", stock: null })),
    ).rejects.toThrow("nullable");
  });

  it.each(["number", "date"] as const)(
    "uses %s IDs in lookups, ordering, ranges, indexes and cursors",
    async (type) => {
      const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
      await db.defineCollection({
        name: "events",
        fields: { key: { type, primary: true }, category: { type: "string" } },
        indexes: [{ name: "category", field: "category", unique: false }],
      });
      const numbers = [100, 1, 20, 2, 10, 3];
      const id = (value: number) => (type === "date" ? new Date(value * 1000) : value);
      await db.transaction(async (tx) => {
        for (const n of numbers) await tx.insertDocument("events", { key: id(n), category: "all" });
      });
      const query = {
        collection: "events",
        orderBy: [{ field: "$id", direction: "ASC" as const }],
        limit: 2,
      };
      const rows = [];
      let cursor: string | undefined;
      do {
        const page = await db.queryPage({ ...query, cursor });
        rows.push(...page.rows);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(rows.map((row) => row.id)).toEqual([1, 2, 3, 10, 20, 100].map(id));
      const plan = await db.explain({
        collection: "events",
        where: { type: "comparison", field: "$id", operator: "eq", value: id(20) },
      });
      expect(JSON.stringify(plan)).toContain("primary-lookup");
      expect(await db.getDocument("events", id(20))).toEqual({ category: "all" });
      const found = await db.findByIndex("events", "category", "all");
      expect(found.map((row) => row.id)).toEqual([1, 2, 3, 10, 20, 100].map(id));
      const range = await db.queryPage({
        collection: "events",
        where: { type: "comparison", field: "$id", operator: "gt", value: id(10) },
        orderBy: [{ field: "$id", direction: "DESC" }],
      });
      expect(range.rows.map((row) => row.id)).toEqual([100, 20].map(id));
      await db.verifyIntegrity();
    },
  );
});
