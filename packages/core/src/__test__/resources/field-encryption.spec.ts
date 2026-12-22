import { describe, expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  DuraxisDatabase,
  normalizeCollection,
  validateQuery,
  type CollectionDefinition,
} from "../../index.js";
import { serializeDocumentJson } from "../../catalog/collection-schema-model.js";
import { sha256 } from "../../integrity/integrity.js";
import { createPhysicalStorage } from "../../physical/composition/physical-storage-factory.js";
import { JSONCodec } from "../../physical/codecs/json/json-codec.js";
import {
  decodeManifest,
  encodeManifest,
  MAX_MANIFEST_BYTES,
} from "../../physical/codecs/json/metadata/manifest-format.js";
import { emptyManifest } from "../../commit/metadata-models.js";

const users = {
  name: "users",
  fields: {
    id: { type: "string", primary: true },
    cpf: { type: "string", encrypted: { mode: "randomized", keyId: "personal-data" } },
  },
  indexes: [],
} as const;

class GuardProbeCodec extends JSONCodec {
  override readonly id = "guard-probe";
  override readonly formatIdentity = "guard-probe-v1";
}

describe("experimental field encryption metadata", () => {
  it("preserves a canonical encryption policy across schema serialization", () => {
    const schema = normalizeCollection(users);
    expect(schema.fields?.cpf.encrypted).toEqual(users.fields.cpf.encrypted);
    expect(Object.isFrozen(schema.fields?.cpf.encrypted)).toBe(true);
    const restored = JSON.parse(JSON.stringify(schema));
    restored.fields.cpf.encrypted = { keyId: "personal-data", mode: "randomized" };
    expect(JSON.stringify(normalizeCollection(restored))).toBe(JSON.stringify(schema));
  });

  it.for([
    null,
    true,
    {},
    { mode: "equality" },
    { mode: "randomized", keyId: " " },
    { mode: "randomized", keyId: 1 },
    { mode: "randomized", key: "secret" },
  ])("rejects invalid encryption metadata %#", (encrypted) => {
    const fields = { ...users.fields, cpf: { type: "string", encrypted } };
    expect(() => normalizeCollection({ ...users, fields } as CollectionDefinition)).toThrow(
      /encryption/i,
    );
  });

  it("rejects automatic generation and updates on encrypted fields", () => {
    for (const options of [
      { type: "string", generated: "uuid" },
      { type: "number", generated: "increment" },
      { type: "date", onUpdate: { kind: "now" } },
    ] as const) {
      const fields = { id: users.fields.id, token: options };
      expect(() => normalizeCollection({ ...users, fields })).not.toThrow();
      const token = { ...options, encrypted: users.fields.cpf.encrypted };
      expect(() => normalizeCollection({ ...users, fields: { ...fields, token } })).toThrow(
        /encrypted.*token/i,
      );
    }
  });

  it("rejects primary keys, uniqueness, defaults, composite indexes and foreign keys", () => {
    for (const options of [
      { primary: true },
      { unique: true },
      { default: "plaintext" },
      { nullable: true, default: null },
    ]) {
      const fields = { ...users.fields, cpf: { ...users.fields.cpf, ...options } };
      expect(() => normalizeCollection({ ...users, fields })).toThrow(/encrypted/i);
    }
    expect(() =>
      normalizeCollection({
        ...users,
        indexes: [
          {
            name: "lookup",
            unique: false,
            fields: [
              { field: "id", order: "ASC" },
              { field: "cpf", order: "ASC" },
            ],
          },
        ],
      }),
    ).toThrow(/encrypted/i);
    expect(() =>
      normalizeCollection({
        ...users,
        foreignKeys: [
          {
            name: "owner",
            field: "cpf",
            references: { collection: "owners", field: "$id" },
            onDelete: "RESTRICT",
          },
        ],
      }),
    ).toThrow(/encrypted/i);
  });

  it("rejects operations that depend on encrypted values", () => {
    const schema = normalizeCollection(users);
    const catalog = new Map([[schema.name, schema]]);
    expect(() =>
      validateQuery(
        {
          collection: "users",
          where: { type: "comparison", field: "cpf", operator: "eq", value: "123" },
        },
        catalog,
      ),
    ).toThrow(/encrypted/i);
    expect(() =>
      validateQuery(
        { collection: "users", orderBy: [{ field: "cpf", direction: "ASC" }] },
        catalog,
      ),
    ).toThrow(/encrypted/i);
    for (const relational of [
      { select: [{ type: "aggregate", function: "count", field: "cpf", alias: "total" }] },
      {
        groupBy: ["cpf"],
        select: [{ type: "aggregate", function: "count", field: "*", alias: "total" }],
      },
    ] as const) {
      expect(() => validateQuery({ collection: "users", relational }, catalog)).toThrow(
        /encrypted/i,
      );
    }
  });

  it("allows entity projection but rejects raw relational selection of encrypted fields", () => {
    const catalog = new Map([["users", normalizeCollection(users)]]);
    expect(() =>
      validateQuery({ collection: "users", projection: ["cpf"] }, catalog),
    ).not.toThrow();
    expect(() =>
      validateQuery(
        {
          collection: "users",
          relational: {
            select: [{ type: "field", field: "cpf", alias: "doc" }],
          },
        },
        catalog,
      ),
    ).toThrow(/encrypted/i);
  });

  it.for(["inner", "left"] as const)(
    "rejects encrypted keys on either side of %s joins",
    (type) => {
      const catalog = new Map([["users", normalizeCollection(users)]]);
      const validate = (...keys: { source: string; target: string }[]) =>
        validateQuery(
          {
            collection: "users",
            alias: "u",
            joins: [{ collection: "users", alias: "other", source: "u", type, keys }],
          },
          catalog,
        );
      const primary = { source: "$id", target: "$id" };
      expect(() => validate(primary)).not.toThrow();
      expect(() => validate({ source: "cpf", target: "$id" })).toThrow(/encrypted/i);
      expect(() => validate({ source: "$id", target: "cpf" })).toThrow(/encrypted/i);
      expect(() => validate(primary, { source: "cpf", target: "cpf" })).toThrow(/encrypted/i);
    },
  );

  it("round-trips encrypted field policies in the manifest", () => {
    const catalog = new Map([[users.name, normalizeCollection(users)]]);
    expect(decodeManifest(encodeManifest({ ...emptyManifest(), catalog })).catalog).toEqual(
      catalog,
    );
  });

  it.for(["classic", "adaptive"] as const)(
    "%s metadata strategy preserves encryption policies",
    (strategy) => {
      const physical = createPhysicalStorage({
        storage: new MemoryStorageDriver(),
        physicalCodec: GuardProbeCodec,
        ...(strategy === "adaptive" ? { physicalStorage: { strategy } } : {}),
      });
      const manifest = {
        ...emptyManifest(),
        catalog: new Map([[users.name, normalizeCollection(users)]]),
        ...(strategy === "adaptive"
          ? { physicalLineages: new Map([[users.name, "00000000-0000-4000-8000-000000000001"]]) }
          : {}),
      };
      const metadata = physical.physical.metadata;
      expect(metadata.decodeManifest(metadata.encodeManifest(manifest)).catalog).toEqual(
        manifest.catalog,
      );
    },
  );

  it("rejects unsupported policies in a checksummed manifest", () => {
    const head = JSON.parse(new TextDecoder().decode(encodeManifest(emptyManifest())));
    const encode = (value: unknown) =>
      new TextEncoder().encode(serializeDocumentJson(value, MAX_MANIFEST_BYTES, true));
    const bytes = (schema: CollectionDefinition) => {
      head.manifest.catalog.users = schema;
      for (const record of [head.manifest, head]) {
        delete record.checksum;
        record.checksum = sha256(encode(record));
      }
      return encode(head);
    };
    const plain = { ...users, fields: { id: users.fields.id } };
    expect(decodeManifest(bytes(normalizeCollection(plain))).catalog.has("users")).toBe(true);
    const invalid = {
      ...users,
      fields: { ...users.fields, cpf: { ...users.fields.cpf, encrypted: { mode: "equality" } } },
    } as unknown as CollectionDefinition;
    expect(() => decodeManifest(bytes(invalid))).toThrow(/field encryption.*cpf/i);
  });

  it("blocks activation and preserves existing data on rejected schema changes", async ({
    onTestFinished,
  }) => {
    const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    onTestFinished(() => db.close());
    const plain = { ...users, fields: { id: users.fields.id, cpf: { type: "string" as const } } };
    await expect(db.defineCollection(users)).rejects.toThrow(/encryption/i);
    await expect(db.defineCollections([{ ...plain, name: "other" }, users])).rejects.toThrow(
      /encryption/i,
    );
    expect(await db.getCollectionDefinitions()).toHaveLength(0);
    await db.defineCollection(plain);
    await db.transaction((tx) => tx.insertDocument("users", { id: "u", cpf: "original" }));
    await expect(db.transaction((tx) => tx.alterCollection("users", users))).rejects.toThrow(
      /encryption/i,
    );
    expect((await db.queryAll({ collection: "users" }))[0]?.document.cpf).toBe("original");
  });
});
