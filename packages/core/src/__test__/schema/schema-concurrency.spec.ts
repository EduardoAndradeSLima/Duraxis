import { describe, expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  DuraxisDatabase,
  TransactionConflictError,
  type CollectionDefinition,
} from "../../index.js";

const schema: CollectionDefinition = {
  name: "items",
  fields: { id: { type: "number", primary: true }, score: { type: "number" } },
  indexes: [],
};
const target: CollectionDefinition = {
  ...schema,
  fields: { ...schema.fields, score: { type: "number", min: 0, integer: true } },
};
function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
async function fixture() {
  const storage = new MemoryStorageDriver();
  const first = new DuraxisDatabase({ storage });
  const second = new DuraxisDatabase({ storage });
  await first.defineCollection(schema);
  await first.transaction((tx) => tx.insertDocument("items", { id: 1, score: 1 }));
  return { first, second, storage };
}

describe("schema publication against concurrent snapshots", () => {
  it.each([
    ["number", 1, { min: 2 }],
    ["number", 3, { max: 2 }],
    ["number", -1, { generated: "increment" }],
    ["string", "😀", { minLength: 2 }],
    ["string", "abc", { maxLength: 2 }],
    ["string", "plain", { generated: "uuid" }],
  ] as const)(
    "atomically rejects constraints on existing %s identity %s",
    async (type, id, constraint) => {
      const storage = new MemoryStorageDriver();
      const db = new DuraxisDatabase({ storage });
      const initial: CollectionDefinition = {
        name: "identities",
        fields: { id: { type, primary: true }, value: { type: "number" } },
        indexes: [],
      };
      await db.defineCollection(initial);
      await db.transaction((tx) => tx.insertDocument("identities", { id, value: 1 }));
      await expect(
        db.transaction(async (tx) => {
          tx.alterCollection("identities", {
            ...initial,
            fields: { ...initial.fields, id: { type, primary: true, ...constraint } },
          });
          tx.putMetadata("migration", new Uint8Array([1]));
          await tx.defineCollection({
            name: "unpublished",
            fields: { id: { type: "number", primary: true } },
            indexes: [],
          });
        }),
      ).rejects.toThrow();
      const reopened = new DuraxisDatabase({ storage });
      expect(await reopened.getCollectionDefinitions()).toEqual(
        await db.getCollectionDefinitions(),
      );
      expect((await reopened.getCollectionDefinitions()).map((s) => s.name)).toEqual([
        "identities",
      ]);
      expect(await reopened.getDocument("identities", id)).toEqual({ value: 1 });
      expect(await reopened.transaction((tx) => tx.getMetadata("migration"))).toBeNull();
      await reopened.verifyIntegrity();
      await Promise.all([db.close(), reopened.close()]);
    },
  );

  it.each([true, false])(
    "revalidates identities after concurrent schema-only advancement (valid=%s)",
    async (valid) => {
      const { first, second, storage } = await fixture();
      const ready = barrier(),
        proceed = barrier();
      const tightening: CollectionDefinition = {
        ...schema,
        fields: { ...schema.fields, id: { type: "number", primary: true, max: 10 } },
      };
      const migration = first.transaction(async (tx) => {
        tx.alterCollection("items", tightening);
        ready.release();
        await proceed.promise;
      });
      const result = migration.then(
        () => true,
        () => false,
      );
      await ready.promise;
      await second.transaction((tx) =>
        tx.insertDocument("items", { id: valid ? 2 : 20, score: 1 }),
      );
      proceed.release();
      expect(await result).toBe(valid);
      const reopened = new DuraxisDatabase({ storage });
      expect((await reopened.getCollectionDefinitions())[0]?.fields?.id.max).toBe(
        valid ? 10 : undefined,
      );
      await reopened.verifyIntegrity();
      await Promise.all([first.close(), second.close(), reopened.close()]);
    },
  );

  it.each(["insert", "update"])(
    "rejects tightening when a concurrent %s commits invalid data",
    async (operation) => {
      const { first, second, storage } = await fixture();
      const ready = barrier(),
        proceed = barrier();
      const migration = first.transaction(async (tx) => {
        tx.alterCollection("items", target);
        tx.putMetadata("migration", new Uint8Array([1]));
        ready.release();
        await proceed.promise;
      });
      const rejection = expect(migration).rejects.toThrow();
      await ready.promise;
      await second.transaction((tx) =>
        operation === "insert"
          ? tx.insertDocument("items", { id: 2, score: -1 })
          : tx.updateDocument("items", 1, { score: -1 }),
      );
      proceed.release();
      await rejection;
      const reopened = new DuraxisDatabase({ storage });
      expect((await reopened.getCollectionDefinitions())[0]?.fields?.score.min).toBeUndefined();
      expect(await reopened.transaction((tx) => tx.getMetadata("migration"))).toBeNull();
      await reopened.verifyIntegrity();
      await Promise.all([first.close(), second.close(), reopened.close()]);
    },
  );

  it("revalidates a schema-only migration against valid concurrent writes", async () => {
    const { first, second } = await fixture();
    const ready = barrier(),
      proceed = barrier();
    const migration = first.transaction(async (tx) => {
      tx.alterCollection("items", target);
      ready.release();
      await proceed.promise;
    });
    await ready.promise;
    await second.transaction((tx) => tx.insertDocument("items", { id: 2, score: 2 }));
    proceed.release();
    await migration;
    expect((await first.getCollectionDefinitions())[0]?.fields?.score.min).toBe(0);
    await first.verifyIntegrity();
    await Promise.all([first.close(), second.close()]);
  });

  it.each(["insert", "update"])(
    "rejects a stale %s after schema publication",
    async (operation) => {
      const { first, second } = await fixture();
      const ready = barrier(),
        proceed = barrier();
      const stale = first.transaction(async (tx) => {
        if (operation === "insert") await tx.insertDocument("items", { id: 2, score: -1 });
        else await tx.updateDocument("items", 1, { score: -1 });
        ready.release();
        await proceed.promise;
      });
      const rejection = expect(stale).rejects.toBeInstanceOf(TransactionConflictError);
      await ready.promise;
      await second.transaction((tx) => tx.alterCollection("items", target));
      proceed.release();
      await rejection;
      expect(await first.getDocument("items", 2)).toBeNull();
      expect(await first.getDocument("items", 1)).toEqual({ score: 1 });
      await first.verifyIntegrity();
      await Promise.all([first.close(), second.close()]);
    },
  );

  it("conflicts competing schema alterations without losing the winner", async () => {
    const { first, second } = await fixture();
    const ready = barrier(),
      proceed = barrier();
    const stale = first.transaction(async (tx) => {
      tx.alterCollection("items", target);
      ready.release();
      await proceed.promise;
    });
    const rejection = expect(stale).rejects.toBeInstanceOf(TransactionConflictError);
    await ready.promise;
    await second.transaction((tx) =>
      tx.alterCollection("items", {
        ...schema,
        fields: { ...schema.fields, score: { type: "number", max: 10 } },
      }),
    );
    proceed.release();
    await rejection;
    expect((await first.getCollectionDefinitions())[0]?.fields?.score.max).toBe(10);
    await first.verifyIntegrity();
    await Promise.all([first.close(), second.close()]);
  });

  it("does not rebase record-dependent transformations onto concurrent writes", async () => {
    const { first, second } = await fixture();
    const ready = barrier(),
      proceed = barrier();
    const stale = first.transaction(async (tx) => {
      await tx.getDocument("items", 1);
      tx.alterCollection("items", target);
      ready.release();
      await proceed.promise;
    });
    const rejection = expect(stale).rejects.toBeInstanceOf(TransactionConflictError);
    await ready.promise;
    await second.transaction((tx) => tx.insertDocument("items", { id: 2, score: 2 }));
    proceed.release();
    await rejection;
    expect((await first.getCollectionDefinitions())[0]?.fields?.score.min).toBeUndefined();
    await Promise.all([first.close(), second.close()]);
  });
  it("preserves a record writer across an unrelated collection schema publication", async () => {
    const { first, second } = await fixture();
    const ready = barrier(),
      proceed = barrier();
    const writer = first.transaction(async (tx) => {
      await tx.updateDocument("items", 1, { score: 2 });
      ready.release();
      await proceed.promise;
    });
    await ready.promise;
    await second.defineCollection({
      name: "unrelated",
      fields: { id: { type: "number", primary: true } },
      indexes: [],
    });
    proceed.release();
    await writer;
    expect(await first.getDocument("items", 1)).toEqual({ score: 2 });
    expect((await first.getCollectionDefinitions()).map((schema) => schema.name)).toEqual([
      "items",
      "unrelated",
    ]);
    await first.verifyIntegrity();
    await Promise.all([first.close(), second.close()]);
  });
});
