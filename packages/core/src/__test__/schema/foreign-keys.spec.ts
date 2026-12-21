import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { describe, expect, it } from "vitest";
import { JSONCodec } from "../../physical/codecs/json/json-codec.js";
import type { PhysicalCodec } from "../../physical/contracts/physical-codec.js";
import {
  DuraxisDatabase,
  InvalidForeignKeyDefinitionError,
  ReferencedRecordNotFoundError,
  ReferencedRecordRestrictedError,
  TransactionConflictError,
  type CollectionDefinition,
  type ReferentialAction,
} from "../../index.js";

function schemas(
  onDelete: ReferentialAction = "RESTRICT",
  nullable = false,
): readonly CollectionDefinition[] {
  return [
    {
      name: "users",
      fields: {
        id: { type: "string", primary: true },
        email: { type: "string" as const, required: true },
      },
      indexes: [],
    },
    {
      name: "posts",
      fields: {
        id: { type: "string", primary: true },
        title: { type: "string" as const, required: true },
        authorId: { type: "string" as const, required: !nullable, nullable },
      },
      indexes: [],
      foreignKeys: [
        {
          name: "author",
          field: "authorId",
          references: { collection: "users", field: "$id" as const },
          onDelete,
        },
      ],
    },
  ];
}

describe("core foreign keys", () => {
  it("carries referenced schema, immutable reference and limits into stored foreign-key decoding", async () => {
    const observed: Array<Parameters<PhysicalCodec["records"]["decode"]>[5]> = [];
    class ContextCodec extends JSONCodec {
      public override readonly id = "foreign-key-context-test-v1";
      public override readonly records: PhysicalCodec["records"] = (() => {
        const base = new JSONCodec().records;
        return Object.freeze({
          ...base,
          decode(...args: Parameters<PhysicalCodec["records"]["decode"]>) {
            observed.push(args[5]);
            return base.decode(...args);
          },
        });
      })();
    }
    const database = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      physicalCodec: ContextCodec,
    });
    await database.defineCollections(schemas());
    await database.transaction((transaction) =>
      transaction.upsertDocument("users", { id: "u1", email: "u@example.com" }),
    );
    await database.transaction((transaction) =>
      transaction.upsertDocument("posts", { id: "p1", title: "post", authorId: "u1" }),
    );

    const context = observed.find(
      (candidate) =>
        candidate?.schema?.name === "users" && candidate.authenticatedReference !== undefined,
    );
    expect(context).toBeDefined();
    expect(context!.authenticatedReference).toMatch(/\/objects\//);
    expect(context?.limits?.logicalDocumentBytes).toBeGreaterThan(0);
    expect(context?.limits?.persistedBytes).toBeGreaterThan(0);
    expect(context?.schema?.name).toBe("users");
    expect(database.getMetrics().resources.current.workingBytes).toBe(0);
    await database.close();
  });

  it("validates final transaction state and rolls invalid writes back", async () => {
    const database = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    await database.defineCollections(schemas());
    await database.transaction(async (tx) => {
      await tx.upsertDocument("users", { ...{ email: "u@example.com" }, id: "u1" });
      await tx.upsertDocument("posts", { ...{ title: "post", authorId: "u1" }, id: "p1" });
    });
    await expect(
      database.transaction(
        async (tx) =>
          await tx.upsertDocument("posts", { ...{ title: "bad", authorId: "missing" }, id: "bad" }),
      ),
    ).rejects.toBeInstanceOf(ReferencedRecordNotFoundError);
    expect(await database.getDocument("posts", "bad")).toBeNull();
    await expect(
      database.transaction(async (tx) => {
        await tx.deleteDocument("users", "u1");
      }),
    ).rejects.toBeInstanceOf(ReferencedRecordRestrictedError);
    await database.transaction(async (tx) => {
      await tx.deleteDocument("posts", "p1");
      await tx.deleteDocument("users", "u1");
    });
    expect(await database.getDocument("users", "u1")).toBeNull();
  });

  it("persists definitions, auto-creates indexes, cascades and sets null", async () => {
    const storage = new MemoryStorageDriver();
    const cascade = new DuraxisDatabase({ storage, namespace: "cascade" });
    await cascade.defineCollections(schemas("CASCADE"));
    await cascade.transaction(async (tx) => {
      await tx.upsertDocument("users", { ...{ email: "u@example.com" }, id: "u1" });
      await tx.upsertDocument("posts", { ...{ title: "post", authorId: "u1" }, id: "p1" });
    });
    await cascade.transaction(async (tx) => await tx.deleteDocument("users", "u1"));
    expect(await cascade.getDocument("posts", "p1")).toBeNull();
    expect(cascade.getMetrics().resources.current.workingBytes).toBe(0);
    const definitions = await new DuraxisDatabase({
      storage,
      namespace: "cascade",
    }).getCollectionDefinitions();
    expect(definitions.find((item) => item.name == "posts")?.foreignKeys?.[0]?.name).toBe("author");
    await cascade.close();
    expect(
      definitions.find((item) => item.name == "posts")?.indexes.map((item) => item.name),
    ).toContain("fk_author");

    const setNull = new DuraxisDatabase({ storage, namespace: "null" });
    await setNull.defineCollections(schemas("SET_NULL", true));
    await setNull.transaction(async (tx) => {
      await tx.upsertDocument("users", { ...{ email: "u@example.com" }, id: "u1" });
      await tx.upsertDocument("posts", { ...{ title: "post", authorId: "u1" }, id: "p1" });
    });
    await setNull.transaction(async (tx) => await tx.deleteDocument("users", "u1"));
    expect((await setNull.getDocument("posts", "p1"))?.authorId).toBeNull();

    const invalid = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    await expect(invalid.defineCollections(schemas("SET_NULL"))).rejects.toBeInstanceOf(
      InvalidForeignKeyDefinitionError,
    );
  });

  it("terminates cyclic cascades without partial publication", async () => {
    const database = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    await database.defineCollections([
      {
        name: "nodesA",
        fields: { id: { type: "string", primary: true }, bId: { type: "string", required: true } },
        indexes: [],
        foreignKeys: [
          {
            name: "b",
            field: "bId",
            references: { collection: "nodesB", field: "$id" },
            onDelete: "CASCADE",
          },
        ],
      },
      {
        name: "nodesB",
        fields: { id: { type: "string", primary: true }, aId: { type: "string", required: true } },
        indexes: [],
        foreignKeys: [
          {
            name: "a",
            field: "aId",
            references: { collection: "nodesA", field: "$id" },
            onDelete: "CASCADE",
          },
        ],
      },
    ]);
    await database.transaction(async (tx) => {
      await tx.upsertDocument("nodesA", { ...{ bId: "b1" }, id: "a1" });
      await tx.upsertDocument("nodesB", { ...{ aId: "a1" }, id: "b1" });
    });
    await database.transaction(async (tx) => await tx.deleteDocument("nodesA", "a1"));
    expect(await database.getDocument("nodesA", "a1")).toBeNull();
    expect(await database.getDocument("nodesB", "b1")).toBeNull();
  });

  it("preserves optimistic conflicts when a parent is concurrently deleted", async () => {
    const database = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    await database.defineCollections(schemas());
    await database.transaction(
      async (tx) => await tx.upsertDocument("users", { ...{ email: "u@example.com" }, id: "u1" }),
    );
    let arrived = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => (release = resolve));
    const run = (action: "reference" | "delete") =>
      database.transaction(async (tx) => {
        if (action == "reference")
          await tx.upsertDocument("posts", { ...{ title: "post", authorId: "u1" }, id: "p1" });
        else await tx.deleteDocument("users", "u1");
        if (++arrived == 2) release();
        await barrier;
      });
    const results = await Promise.allSettled([run("reference"), run("delete")]);
    expect(results.filter((result) => result.status == "rejected")).toHaveLength(1);
    const reason = results.find((result) => result.status == "rejected");
    expect(
      reason?.status == "rejected" &&
        (reason.reason instanceof TransactionConflictError ||
          reason.reason instanceof ReferencedRecordRestrictedError),
    ).toBe(true);
  });
});
