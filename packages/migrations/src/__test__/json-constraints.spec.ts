import { describe, expect, it, vi } from "vitest";
import { DuraxisDatabase, type CollectionDefinition, type FieldDefinition } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  createSnapshot,
  validateSnapshot,
  schemaHash,
  diffSchemas,
  applySchemaPlan,
  createMigrationContext,
} from "../index.js";
const schema: CollectionDefinition = {
  name: "constrained",
  fields: {
    id: { type: "number", primary: true },
    label: { type: "string" },
    score: { type: "number" },
    data: { type: "json", default: [{ kind: "now", nested: [] }] },
  },
  indexes: [],
};
describe("JSON and constraint migrations", () => {
  it("round trips snapshots and hashes JSON defaults canonically", () => {
    const trap = vi.fn(() => {
      throw new Error("user code executed");
    });
    expect(() =>
      schemaHash(new Proxy([schema], { get: trap, getPrototypeOf: trap, ownKeys: trap })),
    ).toThrow();
    expect(trap).not.toHaveBeenCalled();
    const snapshot = createSnapshot(null, null, [schema]);
    validateSnapshot(JSON.parse(JSON.stringify(snapshot)));
    expect(Array.isArray(snapshot.collections[0]?.fields?.data.default)).toBe(true);
    const next = {
      ...schema,
      fields: {
        ...schema.fields,
        data: { type: "json" as const, default: [{ nested: [], kind: "now" }] },
      },
    };
    expect(schemaHash([next])).toBe(schemaHash([schema]));
    next.fields.data.default[0]!.kind = "uuid";
    expect(diffSchemas([schema], [next]).operations[0]?.name).toBe("data");
  });
  it.each([
    ["label", { type: "string", minLength: 3 }],
    ["label", { type: "string", maxLength: 1 }],
    ["score", { type: "number", min: 2 }],
    ["score", { type: "number", max: 0 }],
    ["score", { type: "number", integer: true }],
  ] as const)("validates tightening %s atomically", async (name, field) => {
    const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    await db.defineCollection(schema);
    await db.transaction((tx) =>
      tx.insertDocument(schema.name, { id: 1, label: "ok", score: 1.5 }),
    );
    const next = { ...schema, fields: { ...schema.fields, [name]: field } };
    const plan = diffSchemas([schema], [next]);
    expect(plan.operations[0]?.risk).toBe("requires-validation");
    await expect(
      db.transaction(async (tx) => {
        await tx.insertDocument(schema.name, { id: 2, label: "ok", score: 1.5 });
        await applySchemaPlan(createMigrationContext(tx), plan);
      }),
    ).rejects.toThrow();
    expect(await db.getDocument(schema.name, 2)).toBeNull();
    expect(schemaHash(await db.getCollectionDefinitions())).toBe(schemaHash([schema]));
    await db.verifyIntegrity();
    await db.close();
  });
  it("classifies relaxation as safe and applies valid tightening", async () => {
    for (const field of [
      { type: "string", minLength: 3, maxLength: 10 },
      { type: "number", min: 0, max: 10, integer: true },
    ] as FieldDefinition[]) {
      const before = { ...schema, fields: { ...schema.fields, value: field } };
      const relaxed = { ...schema, fields: { ...schema.fields, value: { type: field.type } } };
      expect(diffSchemas([before], [relaxed]).operations[0]?.risk).toBe("safe");
    }
    const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    await db.defineCollection(schema);
    await db.transaction((tx) => tx.insertDocument(schema.name, { id: 1, label: "ok", score: 1 }));
    const next = {
      ...schema,
      fields: {
        ...schema.fields,
        score: { type: "number" as const, integer: true, min: 0, max: 100 },
      },
    };
    await db.transaction((tx) =>
      applySchemaPlan(createMigrationContext(tx), diffSchemas([schema], [next])),
    );
    await expect(
      db.transaction((tx) => tx.insertDocument(schema.name, { id: 2, score: 1.5 })),
    ).rejects.toThrow();
    await db.close();
  });
});
