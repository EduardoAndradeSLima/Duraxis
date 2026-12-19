import { describe, expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase, TransactionConcurrency } from "../index.js";
import { FieldEncryption } from "../security/field-encryption.js";

const location = { collection: "readers", recordKey: "r1", field: "notes" };
const plaintext = Buffer.from("Devolução agendada");
const first = Buffer.alloc(32, 1);
const second = Buffer.alloc(32, 2);

describe("field keys in database transactions", () => {
  const readers = {
    name: "readers",
    fields: {
      id: { type: "string", primary: true },
      notes: { type: "string", encrypted: { mode: "randomized" } },
    },
    indexes: [],
  } as const;

  it("rejects invalid keys before claiming storage", async () => {
    const storage = new MemoryStorageDriver();
    expect(
      () => new DuraxisDatabase({ storage, encryption: { keys: { first: Buffer.alloc(31) } } }),
    ).toThrow(/Invalid field encryption key/);
    const db = new DuraxisDatabase({ storage });
    try {
      await expect(db.defineCollection(readers)).rejects.toThrow(
        /Missing field encryption key for readers.notes/,
      );
    } finally {
      await db.close();
    }
  });

  it("resolves default and named keys before schema activation", async () => {
    const keys = { first, second };
    const db = new DuraxisDatabase({ storage: new MemoryStorageDriver(), encryption: { keys } });
    const named = (keyId: string) => ({
      ...readers,
      fields: {
        ...readers.fields,
        notes: { ...readers.fields.notes, encrypted: { mode: "randomized" as const, keyId } },
      },
    });
    try {
      for (const schema of [readers, named("second")])
        await expect(db.transaction(async (tx) => tx.defineCollection(schema))).rejects.toThrow(
          /cannot be enabled yet: notes/,
        );
      await expect(
        db.transaction(async (tx) => tx.defineCollections([named("missing")])),
      ).rejects.toThrow(/Missing field encryption key for readers.notes/);
      await expect(
        db.transaction(async (tx) => tx.defineCollection(readers), {
          concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
        }),
      ).rejects.toThrow(/Unsupported pessimistic transaction operation/);
      expect(await db.getCollectionDefinitions()).toHaveLength(0);
    } finally {
      await db.close();
    }
  });
});

describe("randomized field encryption", () => {
  it("persists the resolved key and uses a fresh nonce for each write", () => {
    const writer = new FieldEncryption({ first, second });
    const a = writer.encrypt(location, plaintext);
    const b = writer.encrypt(location, plaintext);
    expect(a).toMatchObject({ version: 1, keyId: "first" });
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    const reader = new FieldEncryption({ second, first });
    expect(reader.decrypt(location, JSON.parse(JSON.stringify(a)))).toEqual(plaintext);
    const explicit = writer.encrypt(location, plaintext, "second");
    expect(explicit.keyId).toBe("second");
    expect(reader.decrypt(location, explicit)).toEqual(plaintext);
  });

  it("binds each value to its collection, record, field and key identifier", () => {
    const encryption = new FieldEncryption({ first, alias: first });
    const value = encryption.encrypt(location, plaintext);
    for (const change of [{ collection: "staff" }, { recordKey: "r2" }, { field: "address" }])
      expect(() => encryption.decrypt({ ...location, ...change }, value)).toThrow(/authenticate/);
    expect(() => encryption.decrypt(location, { ...value, keyId: "alias" })).toThrow(
      /authenticate/,
    );
  });

  it("rejects an unknown format, malformed data and modified ciphertext", () => {
    const encryption = new FieldEncryption({ first });
    const value = encryption.encrypt(location, plaintext);
    expect(() => encryption.decrypt(location, { ...value, version: 2 })).toThrow(/version/);
    for (const change of [{ tag: "" }, { nonce: "!" }, { ciphertext: value.ciphertext + "=" }])
      expect(() => encryption.decrypt(location, { ...value, ...change })).toThrow(/Invalid/);
    const bytes = Buffer.from(value.ciphertext, "base64url");
    bytes[0] = bytes[0]! ^ 1;
    expect(() =>
      encryption.decrypt(location, { ...value, ciphertext: bytes.toString("base64url") }),
    ).toThrow(/authenticate/);
  });

  it("rejects missing and invalid keys on setup, write and read", () => {
    expect(() => new FieldEncryption({})).toThrow(/requires a key/);
    expect(() => new FieldEncryption({ first, second: Buffer.alloc(31) })).toThrow(/Invalid/);
    expect(() => new FieldEncryption({ " ": first })).toThrow(/Invalid/);
    const encryption = new FieldEncryption({ first });
    expect(() => encryption.encrypt(location, plaintext, "missing")).toThrow(/Missing/);
    const value = encryption.encrypt(location, plaintext);
    expect(() => new FieldEncryption({ second }).decrypt(location, value)).toThrow(/Missing/);
    expect(() => new FieldEncryption({ first: second }).decrypt(location, value)).toThrow(
      /authenticate/,
    );
  });

  it("owns its key copies and releases them on close", () => {
    const key = Buffer.from(first);
    const encryption = new FieldEncryption({ key });
    key.fill(3);
    const value = encryption.encrypt(location, plaintext);
    expect(new FieldEncryption({ key: first }).decrypt(location, value)).toEqual(plaintext);
    encryption.close();
    expect(key).toEqual(Buffer.alloc(32, 3));
    expect(() => encryption.encrypt(location, plaintext)).toThrow(/Missing/);
    expect(() => encryption.decrypt(location, value)).toThrow(/Missing/);
  });
});
