import { describe, expect, it } from "vitest";
import { DuraxisDatabase, type CollectionDefinition } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  createMigrationContext,
  createSnapshot,
  validateSnapshot,
  schemaHash,
  diffSchemas,
} from "../index.js";
const schema: CollectionDefinition = {
  name: "items",
  fields: {
    id: { type: "number", primary: true },
    name: { type: "string" },
    created: { type: "date", immutable: true, default: { kind: "now" } },
    updated: { type: "date", default: { kind: "now" }, onUpdate: { kind: "now" } },
  },
  indexes: [],
  allowAdditionalFields: false,
};
describe("generated schema evolution", () => {
  it("serializes expressions canonically and detects incompatible snapshot formats", () => {
    const snapshot = createSnapshot(null, null, [schema]);
    validateSnapshot(JSON.parse(JSON.stringify(snapshot)));
    const reordered: CollectionDefinition = {
      ...schema,
      fields: { ...schema.fields, id: { primary: true, type: "number" } },
    };
    expect(schemaHash([reordered])).toBe(schemaHash([schema]));
    expect(() => validateSnapshot({ ...snapshot, formatVersion: 2 } as never)).toThrow(
      "incompatible",
    );
    const next = {
      ...schema,
      fields: {
        ...schema.fields,
        id: { type: "number" as const, primary: true, generated: "increment" as const },
        name: { type: "string" as const, default: "future" },
      },
    };
    expect(diffSchemas([schema], [next]).operations.map((operation) => operation.name)).toEqual([
      "id",
      "name",
    ]);
  });
  it("initializes sequences once, preserves historical timestamps during transformations and applies changed defaults to future insertions", async () => {
    const storage = new MemoryStorageDriver();
    const db = new DuraxisDatabase({ storage, clock: () => new Date("2026-01-01T00:00:00.000Z") });
    await db.defineCollection(schema);
    await db.transaction((tx) => tx.insertDocument("items", { id: 40, name: "old" }));
    const original = await db.getDocument("items", 40);
    const next: CollectionDefinition = {
      ...schema,
      fields: {
        ...schema.fields,
        id: { type: "number", primary: true, generated: "increment" },
        name: { type: "string", default: "future" },
      },
    };
    await db.transaction((tx) => tx.alterCollection("items", next));
    await db.transaction(async (tx) => {
      const context = createMigrationContext(tx);
      await context.schema.renameField("items", "name", "title");
      await context.transform("items", (document) => ({ ...document, title: "transformed" }));
    });
    expect(await db.getDocument("items", 40)).toEqual({
      ...original,
      name: undefined,
      title: "transformed",
    });
    const inserted = await db.transaction((tx) => tx.insertDocument("items", {}));
    expect(inserted.id).toBe(41);
    expect(inserted.document.title).toBe("future");
    await db.verifyIntegrity();
  });
  it("reconciles high-water marks when incremental generation is disabled and reintroduced", async () => {
    const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    const incremental: CollectionDefinition = {
      ...schema,
      fields: { ...schema.fields, id: { type: "number", primary: true, generated: "increment" } },
    };
    await db.defineCollection(incremental);
    await db.transaction((tx) => tx.insertDocument("items", {}));
    await db.transaction((tx) => tx.alterCollection("items", schema));
    await db.transaction((tx) => tx.insertDocument("items", { id: 100 }));
    await db.transaction((tx) => tx.alterCollection("items", incremental));
    expect((await db.transaction((tx) => tx.insertDocument("items", {}))).id).toBe(101);
    await db.transaction((tx) => tx.alterCollection("items", schema));
    await db.transaction((tx) => tx.insertDocument("items", { id: 200 }));
    await db.transaction(async (tx) => {
      tx.alterCollection("items", incremental);
      expect((await tx.insertDocument("items", {})).id).toBe(201);
      expect((await tx.insertDocument("items", {})).id).toBe(202);
    });
  });

  it("requires explicit backfills and rejects partial primary-key transformations", async () => {
    const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    await db.defineCollection(schema);
    await db.transaction((tx) => tx.insertDocument("items", { id: 1 }));
    const required: CollectionDefinition = {
      ...schema,
      fields: {
        ...schema.fields,
        added: { type: "date", required: true, default: { kind: "now" } },
      },
    };
    await expect(db.transaction((tx) => tx.alterCollection("items", required))).rejects.toThrow(
      "added",
    );
    await db.transaction(async (tx) => {
      tx.alterCollection("items", required);
      await createMigrationContext(tx).transform("items", (document) => ({
        ...document,
        added: "2000-01-01T00:00:00.000Z",
      }));
    });
    await expect(
      db.transaction((tx) =>
        tx.alterCollection("items", {
          ...required,
          fields: { ...required.fields, id: { type: "string", primary: true } },
        }),
      ),
    ).rejects.toThrow("primary");
    expect(await db.getDocument("items", 1)).toMatchObject({ added: "2000-01-01T00:00:00.000Z" });
  });
});
