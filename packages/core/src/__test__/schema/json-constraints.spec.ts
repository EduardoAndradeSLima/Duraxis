import { describe, expect, it } from "vitest";
import {
  normalizeColumnValue,
  validateGenerationRule,
  generateDocumentValues,
} from "../../generation/generated-value.js";
import {
  normalizeCollection,
  type FieldDefinition,
} from "../../catalog/collection-schema-model.js";
import { SCHEMA_TRANSFORMATION } from "../../transactions/transaction.js";
import { DuraxisDatabase } from "../../database/duraxis-database.js";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const schema = {
  name: "json_items",
  fields: {
    id: { type: "number", primary: true },
    label: { type: "string", minLength: 1, maxLength: 3 },
    score: { type: "number", min: -1, max: 10, integer: true },
    data: { type: "json", required: true, default: [] },
  },
  indexes: [{ name: "label", field: "label", unique: false }],
} as const;

describe("JSON and declarative constraints", () => {
  it.each([{}, [], { nested: [null, { ok: true }, [1, "x"]] }, "x", 1, false])(
    "accepts JSON %j",
    (value) => {
      expect(normalizeColumnValue({ type: "json" }, value)).toEqual(value);
    },
  );
  it("rejects unsafe JSON without invoking hooks", () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    let invoked = false;
    const accessor = Object.defineProperty({}, "x", {
      get() {
        invoked = true;
        return 1;
      },
    });
    const hidden = Object.defineProperty({}, "toJSON", {
      value() {
        invoked = true;
        return {};
      },
    });
    for (const value of [
      undefined,
      NaN,
      Infinity,
      1n,
      new Date(),
      () => 1,
      Symbol(),
      new Map(),
      new Set(),
      new Uint8Array(),
      new (class {})(),
      cycle,
      Array(2),
      { x: undefined },
      { x: NaN },
      accessor,
      hidden,
      JSON.parse('{"__proto__":{}}'),
      { constructor: 1 },
      { [Symbol()]: 1 },
    ])
      expect(() => normalizeColumnValue({ type: "json" }, value)).toThrow();
    const proxy = new Proxy(
      {},
      {
        get() {
          invoked = true;
          throw new Error("must not execute");
        },
        ownKeys() {
          invoked = true;
          throw new Error("must not execute");
        },
      },
    );
    expect(() => normalizeColumnValue({ type: "json" }, { proxy })).toThrow();
    const arrayPrototype = Array.prototype as unknown as Record<string, unknown>;
    const originalHook = Object.getOwnPropertyDescriptor(arrayPrototype, "toJSON");
    Object.defineProperty(arrayPrototype, "toJSON", {
      configurable: true,
      value() {
        invoked = true;
        return {};
      },
    });
    try {
      expect(() => normalizeColumnValue({ type: "json" }, [])).toThrow();
    } finally {
      if (originalHook) Object.defineProperty(arrayPrototype, "toJSON", originalHook);
      else delete arrayPrototype.toJSON;
    }
    expect(invoked).toBe(false);
    expect(() => normalizeColumnValue({ type: "json" }, null)).toThrow();
    expect(normalizeColumnValue({ type: "json", nullable: true }, null)).toBeNull();
  });
  it("validates ranges, Unicode boundaries and schema defaults", async () => {
    expect(
      normalizeColumnValue({ type: "string", minLength: 2, maxLength: 2 }, "\u{1F600}\u{10400}"),
    ).toBe("\u{1F600}\u{10400}");
    expect(normalizeColumnValue({ type: "string", maxLength: 0 }, "")).toBe("");
    for (const rule of [
      { type: "number", min: Infinity },
      { type: "number", integer: 1 },
      { type: "number", min: 2, max: 1 },
      { type: "string", minLength: -1 },
      { type: "string", maxLength: 1.5 },
      { type: "string", minLength: 2, maxLength: 1 },
      { type: "json", min: 1 },
      { type: "boolean", maxLength: 1 },
      { type: "number", min: 1, default: 0 },
      { type: "string", maxLength: 2, default: { kind: "uuid", version: 4 } },
      { type: "json", default: { x: undefined } },
    ])
      expect(() => validateGenerationRule(rule as FieldDefinition)).toThrow();
    for (const value of [-1, 10])
      expect(normalizeColumnValue(schema.fields.score, value)).toBe(value);
    for (const value of [-2, 11, 1.5, NaN, Infinity])
      expect(() => normalizeColumnValue(schema.fields.score, value)).toThrow();
    await expect(
      generateDocumentValues(
        { n: { type: "number", generated: "increment", max: 1 } },
        {},
        { operation: "insert", now: new Date(), sequence: async () => 2 },
      ),
    ).rejects.toThrow();
  });
  it("copies literal defaults including expression-shaped objects", async () => {
    const rules = {
      a: { type: "json", default: [] },
      b: { type: "json", default: { kind: "uuid", version: 4, nested: [] } },
    } as const;
    // Mutable JSON literals are deliberately used for independently cloned defaults.
    const generate = () =>
      generateDocumentValues(
        rules as unknown as Record<string, FieldDefinition>,
        {},
        { operation: "insert", now: new Date(), sequence: async () => 1 },
      );
    const a = await generate(),
      b = await generate();
    (a.a as unknown[]).push(1);
    expect(b.a).toEqual([]);
    expect(b.b).toEqual(rules.b.default);
    expect(a.b).not.toBe(b.b);
    expect(Array.isArray(normalizeCollection(schema).fields!.data.default)).toBe(true);
  });
  it("persists JSON, replaces columns, and rolls back rejected mutations and schema changes", async () => {
    const storage = new MemoryStorageDriver();
    let db = new DuraxisDatabase({ storage });
    await db.defineCollection(schema);
    await db.transaction((tx) =>
      tx.insertDocument(schema.name, {
        id: 1,
        label: "one",
        score: 0,
        data: { old: true, nested: [null] },
      }),
    );
    await db.transaction((tx) => tx.updateDocument(schema.name, 1, { data: { new: [] } }));
    expect((await db.findByIndex(schema.name, "label", "one"))[0]?.document.data).toEqual({
      new: [],
    });
    for (const bad of [{ score: 1.1 }, { label: "long" }, { data: { x: undefined } }]) {
      await expect(
        db.transaction(async (tx) => {
          await tx.insertDocument(schema.name, { id: 2, label: "two" });
          await tx.updateDocument(schema.name, 1, bad);
        }),
      ).rejects.toThrow();
      expect(await db.getDocument(schema.name, 2)).toBeNull();
    }
    await expect(
      db.transaction((tx) =>
        tx.alterCollection(schema.name, {
          ...schema,
          fields: { ...schema.fields, label: { type: "string", maxLength: 2 } },
        }),
      ),
    ).rejects.toThrow();
    expect((await db.getCollectionDefinitions())[0]?.fields?.label.maxLength).toBe(3);
    await db.close();
    db = new DuraxisDatabase({ storage });
    expect((await db.getDocument(schema.name, 1))?.data).toEqual({ new: [] });
    expect(Array.isArray((await db.getCollectionDefinitions())[0]?.fields?.data.default)).toBe(
      true,
    );
    await db.verifyIntegrity();
    await db.close();
  });
  it("rejects JSON indexes, keys, scalar queries, and sorting but permits projection", async () => {
    for (const field of [
      { type: "json", primary: true },
      { type: "json", unique: true },
    ])
      expect(() =>
        normalizeCollection({ ...schema, fields: { id: field as FieldDefinition } }),
      ).toThrow();
    expect(() =>
      normalizeCollection({
        ...schema,
        indexes: [
          {
            name: "data",
            unique: false,
            fields: [
              { field: "label", order: "ASC" },
              { field: "data", order: "ASC" },
            ],
          },
        ],
      }),
    ).toThrow();
    const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    await db.defineCollection(schema);
    const { validateQuery } = await import("../../query/validation/query-validator.js");
    const catalog = new Map([[schema.name, normalizeCollection(schema)]]);
    for (const where of [
      { type: "comparison", field: "data", operator: "eq", value: null },
      { type: "in", field: "data", values: [] },
    ])
      expect(() => validateQuery({ collection: schema.name, where } as never, catalog)).toThrow();
    expect(() =>
      validateQuery(
        { collection: schema.name, orderBy: [{ field: "data", direction: "ASC" }] },
        catalog,
      ),
    ).toThrow();
    expect(() =>
      validateQuery(
        { collection: schema.name, projection: ["data"], where: { type: "isNull", field: "data" } },
        catalog,
      ),
    ).not.toThrow();
    await db.close();
  });
  it("enforces document size, depth, and memory limits for JSON", async () => {
    for (const resources of [
      { maxDocumentBytes: 100 },
      { maxDocumentDepth: 2 },
      { maxTransactionWorkingBytes: 131072, maxStorageReadBytes: 4096 },
    ]) {
      const db = new DuraxisDatabase({ storage: new MemoryStorageDriver(), resources });
      await db.defineCollection(schema);
      await expect(
        db.transaction((tx) =>
          tx.insertDocument(schema.name, {
            id: 1,
            data: { nested: { deeply: ["x".repeat(100000)] } },
          }),
        ),
      ).rejects.toThrow();
      expect(await db.getDocument(schema.name, 1)).toBeNull();
      await db.close();
    }
  });
  it("applies depth limits to generated defaults and schema transformations", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      resources: { maxDocumentDepth: 2 },
    });
    await db.defineCollection(schema);
    await db.transaction((tx) => tx.insertDocument(schema.name, { id: 1, data: {} }));
    await expect(
      db.transaction((tx) => tx[SCHEMA_TRANSFORMATION](schema.name, 1, { data: { a: { b: {} } } })),
    ).rejects.toThrow();
    expect((await db.getDocument(schema.name, 1))?.data).toEqual({});
    await expect(
      db.transaction((tx) =>
        tx.alterCollection(schema.name, {
          ...schema,
          fields: { ...schema.fields, data: { type: "json", default: { a: { b: {} } } } },
        }),
      ),
    ).rejects.toThrow();
    await db.transaction((tx) => tx.insertDocument(schema.name, { id: 2 }));
    expect(await db.getDocument(schema.name, 2)).toEqual({ data: [] });
    await db.close();
  });
});
