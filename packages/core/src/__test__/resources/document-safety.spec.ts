import { SCHEMA_TRANSFORMATION } from "../../transactions/transaction.js";
import { describe, expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  DuraxisDatabase,
  TransactionConcurrency,
  ResourceExhaustedError,
  type CollectionDefinition,
} from "../../index.js";
import { estimateBytes, resourceLimits } from "../../resources/resource-manager.js";
import { validateJsonValue } from "../../generation/generated-value.js";

const schema: CollectionDefinition = {
  name: "safe",
  fields: {
    id: { type: "number", primary: true },
    json: { type: "json", nullable: true },
    date: { type: "date" },
  },
  indexes: [],
  allowAdditionalFields: true,
};
async function fixture(resources = {}) {
  const storage = new MemoryStorageDriver();
  const db = new DuraxisDatabase({ storage, resources });
  await db.defineCollection(schema);
  return { db, storage };
}

describe("document safety at Core admission", () => {
  it.each(["json", "extra"])(
    "rejects unsafe %s values without executing user code",
    async (field) => {
      const { db } = await fixture();
      const executed = vi.fn(() => {
        throw new Error("user code executed");
      });
      const proxy = new Proxy(
        {},
        {
          get: executed,
          ownKeys: executed,
          getPrototypeOf: executed,
          has: executed,
          getOwnPropertyDescriptor: executed,
        },
      );
      const cycle: Record<string, unknown> = {};
      cycle.self = cycle;
      const unsafe = [
        proxy,
        Object.create(proxy),
        Object.defineProperty({}, "x", { enumerable: true, get: executed }),
        { toJSON: executed },
        Object.defineProperty({}, "hidden", { value: 1 }),
        { [Symbol()]: 1 },
        { constructor: 1 },
        JSON.parse('{"__proto__":1}'),
        new Map(),
        new Date(),
        new Uint8Array(),
        new (class {})(),
        cycle,
        Array(2),
        Object.assign([1], { extra: 2 }),
        { nested: undefined },
        { nested: NaN },
        { nested: Infinity },
        { nested: executed },
        { nested: Symbol() },
        { nested: 1n },
      ];
      for (const value of unsafe) {
        await expect(
          db.transaction((tx) => tx.insertDocument("safe", { id: 1, [field]: value })),
        ).rejects.toThrow();
        await expect(
          db.transaction((tx) => tx.upsertDocument("safe", { id: 1, [field]: value })),
        ).rejects.toThrow();
      }
      expect(executed).not.toHaveBeenCalled();
      expect(await db.scanCollection("safe")).toEqual([]);
      expect(db.getMetrics().resources.current.workingBytes).toBe(0);
      await db.close();
    },
  );

  it("rejects root proxies without executing any traps", async () => {
    const { db } = await fixture();
    const trap = vi.fn();
    const input = new Proxy(
      {},
      { ownKeys: trap, get: trap, getPrototypeOf: trap, has: trap },
    ) as Record<string, unknown>;
    await expect(db.transaction((tx) => tx.insertDocument("safe", input))).rejects.toThrow();
    await expect(db.transaction((tx) => tx.upsertDocument("safe", input))).rejects.toThrow();
    expect(trap).not.toHaveBeenCalled();
    await db.close();
  });

  it.each([TransactionConcurrency.OPTIMISTIC, TransactionConcurrency.PESSIMISTIC_WRITE])(
    "captures queued insert, update and upsert references synchronously (%s)",
    async (concurrency) => {
      const { db } = await fixture();
      await db.transaction(
        async (tx) => {
          const input = { id: 1, json: { value: "original" }, extra: [1], date: new Date(0) };
          const pending = tx.insertDocument("safe", input);
          input.json.value = "changed";
          input.extra.push(2);
          input.date.setTime(1000);
          await pending;
          const changes = { json: { value: "updated" } };
          const update = tx.updateDocument("safe", 1, changes);
          changes.json.value = "changed";
          await update;
          const upsert = { id: 2, extra: { value: "upsert" } };
          const save = tx.upsertDocument("safe", upsert);
          upsert.extra.value = "changed";
          await save;
        },
        { concurrency },
      );
      expect(await db.getDocument("safe", 1)).toMatchObject({
        json: { value: "updated" },
        extra: [1],
        date: new Date(0).toISOString(),
      });
      expect(await db.getDocument("safe", 2)).toEqual({ extra: { value: "upsert" } });
      await db.close();
    },
  );

  it("distinguishes omitted declared columns, additional undefined, and nested null", async () => {
    const { db } = await fixture();
    await db.transaction((tx) => tx.insertDocument("safe", { id: 1, json: undefined }));
    await db.transaction((tx) =>
      tx.insertDocument("safe", { id: 2, json: null, extra: { nested: null } }),
    );
    expect(await db.getDocument("safe", 1)).toEqual({});
    expect(await db.getDocument("safe", 2)).toEqual({ json: null, extra: { nested: null } });
    await expect(
      db.transaction((tx) => tx.insertDocument("safe", { id: 3, extra: undefined })),
    ).rejects.toThrow();
    const input = { id: 4, json: -0, extra: { negative: -0, array: [-0] } };
    const written = await db.transaction((tx) => tx.insertDocument("safe", input));
    expect(Object.is(written.document.json, -0)).toBe(false);
    expect(Object.is((written.document.extra as { negative: number }).negative, -0)).toBe(false);
    expect(Object.is(input.json, -0)).toBe(true);
    expect(await db.getDocument("safe", 4)).toEqual({
      json: 0,
      extra: { negative: 0, array: [0] },
    });
    await db.close();
  });

  it("bounds aggregate serialized UTF-8 bytes and releases resources after rejection", async () => {
    const { db } = await fixture({ maxDocumentBytes: 128 });
    await expect(
      db.transaction((tx) =>
        tx.insertDocument("safe", { id: 1, json: "\u00e9".repeat(40), extra: "\u00e9".repeat(40) }),
      ),
    ).rejects.toBeInstanceOf(ResourceExhaustedError);
    await db.transaction((tx) => tx.insertDocument("safe", { id: 1, json: "ok" }));
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    await db.close();
  });

  it("uses configured depths above and below the former fixed limit", async () => {
    let value: unknown = null;
    for (let i = 0; i < 80; i++) value = { child: value };
    const { db } = await fixture({ maxDocumentDepth: 100 });
    await db.transaction((tx) => tx.insertDocument("safe", { id: 1, json: value }));
    await db.verifyIntegrity();
    await db.close();
    const small = await fixture({ maxDocumentDepth: 4 });
    await expect(
      small.db.transaction((tx) => tx.insertDocument("safe", { id: 1, extra: value })),
    ).rejects.toBeInstanceOf(ResourceExhaustedError);
    await small.db.close();
  });

  it("rejects defaults over the effective aggregate document budget before publication", async () => {
    const { db } = await fixture({ maxDocumentBytes: 128 });
    const fields = {
      ...schema.fields,
      a: { type: "json" as const, default: "x".repeat(70) },
      b: { type: "json" as const, default: "x".repeat(70) },
    };
    await expect(
      db.defineCollection({ ...schema, name: "defaults", fields }),
    ).rejects.toBeInstanceOf(ResourceExhaustedError);
    await expect(
      db.transaction((tx) => tx.alterCollection("safe", { ...schema, fields })),
    ).rejects.toBeInstanceOf(ResourceExhaustedError);
    expect((await db.getCollectionDefinitions()).map((item) => item.name)).toEqual(["safe"]);
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    await db.close();
  });

  it("bounds wide inputs before cloning and deep estimation without recursion", async () => {
    const { db } = await fixture({
      maxTransactionWorkingBytes: 1_000_000,
      maxStorageReadBytes: 4096,
    });

    await expect(
      db.transaction((tx) =>
        tx.insertDocument("safe", { id: 1, extra: new Array(100_000).fill(0) }),
      ),
    ).rejects.toBeInstanceOf(ResourceExhaustedError);

    let value: unknown = 0;
    for (let i = 0; i < 10_000; i++) value = { child: value };
    expect(() => estimateBytes(value, 10_000_000, 20_000)).not.toThrow();
    expect(() => validateJsonValue(value, resourceLimits({ maxDocumentDepth: 4 }))).toThrow(
      ResourceExhaustedError,
    );
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    await db.close();
  });
  it("shares database working budgets between queued writes and releases rejected reservations", async () => {
    const { db } = await fixture({
      maxDocumentBytes: 2_000_000,
      maxDatabaseWorkingBytes: 20_000_000,
      // Keep this test focused on the shared working budget while allowing either
      // 1 MiB document to fit the independent persisted-read byte limit.
      maxStorageReadBytes: 2_000_000,
    });
    await db.transaction(async (tx) => {
      const results = await Promise.allSettled([
        tx.insertDocument("safe", { id: 1, extra: "x".repeat(1_000_000) }),
        tx.insertDocument("safe", { id: 2, extra: "x".repeat(1_000_000) }),
      ]);
      const rejected = results.filter((result) => result.status === "rejected");
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ResourceExhaustedError);
    });
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);

    await db.close();
  });

  it("releases captured input reservations when a queued operation is cancelled", async () => {
    const { db } = await fixture();
    const controller = new AbortController();
    await expect(
      db.transaction(
        async (tx) => {
          const pending = tx.insertDocument("safe", { id: 1, extra: "x".repeat(10_000) });
          controller.abort(new Error("cancelled by test"));
          await pending;
        },
        { signal: controller.signal },
      ),
    ).rejects.toThrow();
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    expect(await db.getDocument("safe", 1)).toBeNull();
    await db.close();
  });

  it("uses configured policy for deep independent defaults across reopening", async () => {
    let value: unknown = [];
    for (let i = 0; i < 6000; i++) value = { child: value };
    const { db, storage } = await fixture({ maxDocumentDepth: 6100 });
    await db.defineCollection({
      name: "deep_defaults",
      fields: {
        id: { type: "number", primary: true },
        data: { type: "json", default: value as never },
      },
      indexes: [],
    });
    const first = await db.transaction((tx) => tx.insertDocument("deep_defaults", { id: 1 }));
    const second = await db.transaction((tx) => tx.insertDocument("deep_defaults", { id: 2 }));
    expect(first.document.data === second.document.data).toBe(false);
    const reopened = new DuraxisDatabase({ storage, resources: { maxDocumentDepth: 6100 } });
    let nested: unknown = (await reopened.getDocument("deep_defaults", 1))!.data;
    let depth = 0;
    while (nested && typeof nested === "object" && "child" in nested) {
      depth++;
      nested = (nested as { child: unknown }).child;
    }
    expect(depth).toBe(6000);
    expect(nested).toEqual([]);
    await reopened.verifyIntegrity();
    await Promise.all([db.close(), reopened.close()]);
  }, 30_000);

  it("rejects lazy pessimistic nested accessors before lock I/O or cloning", async () => {
    const { db } = await fixture();
    const getter = vi.fn(() => 1);
    const value = Object.defineProperty({}, "nested", { enumerable: true, get: getter });
    await expect(
      db.transaction((tx) => tx.insertDocument("safe", { id: 1, extra: value }), {
        concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
      }),
    ).rejects.toThrow();
    expect(getter).not.toHaveBeenCalled();
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    await db.close();
  });

  it("rejects unsafe schema metadata without invoking accessors or proxy traps", async () => {
    const { db } = await fixture();
    const trap = vi.fn(() => {
      throw new Error("user code executed");
    });
    for (const definition of [
      new Proxy({}, { get: trap, ownKeys: trap, getPrototypeOf: trap }),
      Object.defineProperty({}, "name", { enumerable: true, get: trap }),
      {
        ...schema,
        name: "bad",
        fields: { ...schema.fields, json: { type: "json", default: { toJSON: trap } } },
      },
    ]) {
      await expect(db.defineCollection(definition as CollectionDefinition)).rejects.toThrow();
    }
    const accessors = Object.defineProperty([], "0", { get: trap, enumerable: true });
    const method = Object.defineProperty([schema], "map", { get: trap });
    for (const definitions of [
      new Proxy([schema], { get: trap, ownKeys: trap, getPrototypeOf: trap }),
      accessors,
      method,
    ]) {
      await expect(db.defineCollections(definitions as CollectionDefinition[])).rejects.toThrow();
    }
    expect(trap).not.toHaveBeenCalled();
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    await db.close();
  });
  it("rejects unsafe batch containers and entries without executing traps or getters", async () => {
    const { db } = await fixture();
    await db.transaction((tx) => tx.insertDocument("safe", { id: 1 }));
    const trap = vi.fn(() => {
      throw new Error("user code executed");
    });
    const array = Object.defineProperty([], "0", { get: trap, enumerable: true });
    const thenable = Object.defineProperty({ id: 1, changes: { extra: 1 } }, "then", { get: trap });
    const iterable = Object.defineProperty({}, Symbol.asyncIterator, { get: trap });
    for (const input of [
      new Proxy([], { get: trap, has: trap, getPrototypeOf: trap }),
      array,
      [new Proxy({ id: 1, changes: {} }, { get: trap, getPrototypeOf: trap, ownKeys: trap })],
      [thenable],
      iterable,
    ]) {
      await expect(
        db.transaction((tx) => tx.updateBatch("safe", input as never)),
      ).rejects.toThrow();
    }
    expect(trap).not.toHaveBeenCalled();
    expect(await db.getDocument("safe", 1)).toEqual({});
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    await db.close();
  });

  it("applies effective default limits to index-only schema alterations", async () => {
    const { db, storage } = await fixture();
    await db.defineCollection({
      name: "defaults",
      fields: {
        id: { type: "number", primary: true },
        data: { type: "json", default: "x".repeat(256) },
      },
      indexes: [],
    });
    const limited = new DuraxisDatabase({ storage, resources: { maxDocumentBytes: 128 } });
    await expect(
      limited.transaction((tx) =>
        tx.addIndex("defaults", { name: "by_id", field: "id", unique: false }),
      ),
    ).rejects.toBeInstanceOf(ResourceExhaustedError);
    expect(
      (await db.getCollectionDefinitions()).find((schema) => schema.name === "defaults")!.indexes,
    ).toHaveLength(0);
    expect(limited.getMetrics().resources.current.workingBytes).toBe(0);
    await Promise.all([db.close(), limited.close()]);
  });
  it("uses configured depth for indexed batches, overlays, returning values and migration scans", async () => {
    const { db } = await fixture({ maxDocumentDepth: 100 });
    let deep: unknown = null;
    for (let i = 0; i < 80; i++) deep = { child: deep };
    await db.transaction((tx) => tx.insertDocument("safe", { id: 1, json: deep, tag: "initial" }));
    await db.transaction(async (tx) => {
      const result = await tx.updateBatch("safe", [{ id: 1, changes: { extra: deep } }], {
        returning: "entities",
      });
      expect(result.modifiedCount).toBe(1);
      expect(result.entities).toHaveLength(1);
      expect((await tx.updateByIds("safe", [1], { json: deep })).matchedCount).toBe(1);
    });
    await db.transaction((tx) =>
      tx.addIndex("safe", { name: "by_tag", field: "tag", unique: false }),
    );
    await db.transaction(async (tx) => {
      await tx.updateDocument("safe", 1, { json: deep, extra: { nested: deep }, tag: "pending" });
      expect(
        (
          await tx.updateOne(
            "safe",
            { type: "comparison", field: "tag", operator: "eq", value: "pending" },
            { extra: deep },
          )
        ).matchedCount,
      ).toBe(1);
    });
    await db.transaction((tx) =>
      tx.alterCollection("safe", {
        ...schema,
        fields: { ...schema.fields, date: { type: "date", nullable: true } },
      }),
    );
    expect(await db.scanCollection("safe")).toHaveLength(1);
    await db.verifyIntegrity();
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    await db.close();
  });
  it("does not count mutation or predicate wrappers against document depth", async () => {
    const { db } = await fixture({ maxDocumentDepth: 2 });
    await db.transaction((tx) => tx.insertDocument("safe", { id: 1, json: { nested: 0 } }));
    await db.transaction(async (tx) => {
      expect(
        (await tx.updateBatch("safe", [{ id: 1, changes: { json: { nested: 1 } } }])).modifiedCount,
      ).toBe(1);
      expect(
        (
          await tx.updateOne(
            "safe",
            {
              type: "and",
              predicates: [
                {
                  type: "and",
                  predicates: [{ type: "comparison", field: "$id", operator: "eq", value: 1 }],
                },
              ],
            },
            { json: { nested: 2 } },
          )
        ).modifiedCount,
      ).toBe(1);
    });
    await expect(
      db.transaction((tx) =>
        tx.updateBatch("safe", [{ id: 1, changes: { json: { nested: { invalid: 3 } } } }]),
      ),
    ).rejects.toBeInstanceOf(ResourceExhaustedError);
    expect(await db.getDocument("safe", 1)).toEqual({ json: { nested: 2 } });
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    await db.close();
  });
  it("captures Date identities as well as documents for administrative transformations", async () => {
    const { db } = await fixture();
    await db.defineCollection({
      name: "date_identity",
      fields: { id: { type: "date", primary: true }, json: { type: "json" } },
      indexes: [],
    });
    await db.transaction(async (tx) => {
      await tx.insertDocument("date_identity", { id: new Date(0), json: { value: "first" } });
      await tx.insertDocument("date_identity", { id: new Date(1), json: { value: "second" } });
    });
    await db.transaction(async (tx) => {
      const identity = new Date(0),
        input = { json: { value: "transformed" } };
      const pending = tx[SCHEMA_TRANSFORMATION]("date_identity", identity, input);
      identity.setTime(1);
      input.json.value = "mutated";
      await pending;
    });
    expect(await db.getDocument("date_identity", new Date(0))).toEqual({
      json: { value: "transformed" },
    });
    expect(await db.getDocument("date_identity", new Date(1))).toEqual({
      json: { value: "second" },
    });
    await db.verifyIntegrity();
    await db.close();
  });
});
