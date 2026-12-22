import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { decodeDocument, DuraxisDatabase, recordKey } from "../../index.js";
import { FieldMemory, decryptField } from "../../security/encrypted-document.js";
import { ResourceScope } from "../../resources/resource-manager.js";
import { FieldEncryption } from "../../security/field-encryption.js";

const collection = "readers";
const fields = { id: { type: "string", primary: true }, name: { type: "string" } } as const;
const notes = { type: "string", encrypted: { mode: "randomized" } } as const;
const readers = { name: collection, fields: { ...fields, notes }, indexes: [] } as const;
const first = Buffer.alloc(32, 1);
const second = Buffer.alloc(32, 2);

it("preserves encrypted JSON after an oversized update and releases its reservations", async ({
  onTestFinished,
}) => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    encryption: { keys: { first } },
    resources: { maxDocumentBytes: 4096, maxDocumentDepth: 32 },
  });
  onTestFinished(() => db.close());
  await db.defineCollection({
    ...readers,
    fields: { ...fields, notes: { ...notes, type: "json" } },
  });
  let nested: unknown = "ação 📚";
  for (let depth = 0; depth < 20; depth++) nested = { child: nested };
  const original = { nested, text: "\n".repeat(100) };
  await db.transaction((tx) => tx.insertDocument(collection, { id: "a", notes: original }));
  const stored = () => db.snapshot((reader) => reader.get(recordKey(collection, "a")));
  const before = await stored();
  await expect(
    db.transaction((tx) =>
      tx.updateDocument(collection, "a", {
        notes: { nested, text: "📚".repeat(850) },
      }),
    ),
  ).rejects.toMatchObject({ resource: "documentBytes", limit: 4096 });
  expect(db.getMetrics().resources.current.workingBytes).toBe(0);
  expect(await stored()).toEqual(before);
  expect((await db.queryAll({ collection, decrypt: true }))[0]!.document.notes).toStrictEqual(
    original,
  );
});

it("releases the transaction budget when an encrypted write cannot reserve scratch space", async ({
  onTestFinished,
}) => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    encryption: { keys: { first } },
    resources: { maxTransactionWorkingBytes: 900000, maxStorageReadBytes: 65536 },
  });
  onTestFinished(() => db.close());
  await db.defineCollection(readers);
  const encrypt = vi.spyOn(FieldEncryption.prototype, "encrypt");
  try {
    const insert = (value: string) =>
      db.transaction((tx) => tx.insertDocument(collection, { id: "a", notes: value }));
    await expect(insert("x".repeat(64000))).rejects.toMatchObject({
      resource: "workingBytes",
      limit: 900000,
    });
    expect(encrypt).not.toHaveBeenCalled();
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    expect(await db.getDocument(collection, "a")).toBeNull();
    await insert("small");
    expect(encrypt).toHaveBeenCalledTimes(1);
    expect((await db.queryAll({ collection, decrypt: true }))[0]!.document).toStrictEqual({
      notes: "small",
    });
  } finally {
    encrypt.mockRestore();
  }
});

it("only decrypts selected fields when a record has multiple encrypted values", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    encryption: { keys: { first } },
  });
  const text = "x".repeat(64000);
  const decrypt = vi.spyOn(FieldEncryption.prototype, "decrypt");
  try {
    await db.defineCollection({ ...readers, fields: { ...readers.fields, address: notes } });
    await db.transaction((tx) =>
      tx.insertDocument(collection, { id: "a", name: "Ada", notes: text, address: text }),
    );
    const both = { collection, decrypt: true } as const;
    expect((await db.queryAll({ ...both, projection: ["name"] }))[0]!.document).toStrictEqual({
      name: "Ada",
    });
    expect(decrypt).not.toHaveBeenCalled();
    expect((await db.queryAll({ collection, decrypt: ["notes"] }))[0]!.document).toStrictEqual({
      name: "Ada",
      notes: text,
    });
    expect(decrypt).toHaveBeenCalledTimes(1);
    expect((await db.queryAll(both))[0]!.document).toStrictEqual({
      name: "Ada",
      notes: text,
      address: text,
    });
    expect(decrypt).toHaveBeenCalledTimes(3);
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
  } finally {
    decrypt.mockRestore();
    await db.close();
  }
});

it("charges retained plaintext while decrypting the next field and recovers after rejection", () => {
  // Isolate the row budget from the physical codec's separate verification reservation.
  const namespace = "test";
  const encryption = new FieldEncryption({ first }, namespace);
  const text = "x".repeat(64000);
  const key = recordKey(collection, "a");
  const encode = (field: string) =>
    encryption.encrypt(
      { namespace, collection, recordKey: key, field },
      Buffer.from(JSON.stringify(text)),
    );
  const a = encode("notes"),
    b = encode("address");
  const scope = new ResourceScope({ workingBytes: 750000 });
  const decrypt = vi.spyOn(encryption, "decrypt");
  const read = (memory: FieldMemory, field: string, value: typeof a) =>
    decryptField(encryption, memory, namespace, collection, key, field, value);
  try {
    const row = new FieldMemory(scope, 64);
    try {
      expect(read(row, "notes", a)).toBe(text);
      expect(() => read(row, "address", b)).toThrow(/workingBytes/);
      expect(decrypt).toHaveBeenCalledTimes(1);
    } finally {
      row.release();
    }
    const next = new FieldMemory(scope, 64);
    try {
      expect(read(next, "address", b)).toBe(text);
      expect(decrypt).toHaveBeenCalledTimes(2);
    } finally {
      next.release();
    }
  } finally {
    decrypt.mockRestore();
    encryption.close();
    scope.close();
  }
});

it("preserves historical key identifiers across default changes and partial updates", async () => {
  const storage = new MemoryStorageDriver();
  const open = (keys: Record<string, Uint8Array>) =>
    new DuraxisDatabase({ storage, encryption: { keys } });
  let db = open({ first });
  const stored = async (id: string) => {
    const raw = await db.snapshot((reader) => reader.get(recordKey(collection, id)));
    return decodeDocument(raw!).notes;
  };
  const query = { collection, decrypt: true } as const;
  try {
    await db.defineCollection(readers);
    await db.transaction((tx) =>
      tx.insertDocument(collection, { id: "a", name: "Ada", notes: "original" }),
    );
    const original = await stored("a");
    expect(original).toMatchObject({ keyId: "first", version: 1 });
    await db.close();

    db = open({ second });
    await db.verifyIntegrity();
    expect(await db.getDocument(collection, "a")).toStrictEqual({ name: "Ada" });
    await expect(db.queryAll(query)).rejects.toThrow(/Missing field encryption key/);
    await expect(
      db.transaction((tx) => tx.updateDocument(collection, "a", { notes: "replacement" })),
    ).rejects.toThrow(/Missing field encryption key/);
    await db.transaction((tx) => tx.updateDocument(collection, "a", { name: "Grace" }));
    expect(await stored("a")).toStrictEqual(original);
    await db.transaction((tx) => tx.insertDocument(collection, { id: "b", notes: "new" }));
    expect(await stored("b")).toMatchObject({ keyId: "second", version: 1 });
    await db.close();

    db = open({ second, first });
    const changed = { ...notes, encrypted: { ...notes.encrypted, keyId: "second" } };
    await expect(
      db.transaction(async (tx) =>
        tx.alterCollection(collection, {
          ...readers,
          fields: { ...fields, notes: changed },
        }),
      ),
    ).rejects.toThrow(/requires a migration/);
    expect((await db.getCollectionDefinitions())[0]!.fields!.notes!.encrypted).toStrictEqual(
      notes.encrypted,
    );
    expect((await db.queryAll(query)).map((row) => row.document)).toStrictEqual([
      { name: "Grace", notes: "original" },
      { notes: "new" },
    ]);
    expect(await stored("a")).toStrictEqual(original);
  } finally {
    await db.close();
  }
});

it("rolls back adding and populating an encrypted field together, then accepts separate transactions", async ({
  onTestFinished,
}) => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    encryption: { keys: { first } },
  });
  onTestFinished(() => db.close());
  await db.defineCollection({ ...readers, fields });
  await db.transaction((tx) => tx.insertDocument(collection, { id: "a", name: "Ada" }));
  await expect(
    db.transaction(async (tx) => {
      tx.alterCollection(collection, readers);
      await tx.updateDocument(collection, "a", { name: "discard", notes: "pending" });
    }),
  ).rejects.toThrow(/readers\.notes.*commit the schema change.*separate transaction/);
  expect((await db.getCollectionDefinitions())[0]!.fields).not.toHaveProperty("notes");
  expect(await db.getDocument(collection, "a")).toStrictEqual({ name: "Ada" });
  await db.transaction(async (tx) => tx.alterCollection(collection, readers));
  await db.transaction((tx) => tx.updateDocument(collection, "a", { notes: "saved" }));
  expect((await db.queryAll({ collection, decrypt: true }))[0]!.document).toStrictEqual({
    name: "Ada",
    notes: "saved",
  });
});

it("rejects enabling encryption on a populated plaintext column without changing its contents", async ({
  onTestFinished,
}) => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    encryption: { keys: { first } },
  });
  onTestFinished(() => db.close());
  await db.defineCollection({ ...readers, fields: { ...fields, notes: { type: "string" } } });
  await db.transaction((tx) => tx.insertDocument(collection, { id: "a", notes: "legacy" }));
  await expect(
    db.transaction(async (tx) => tx.alterCollection(collection, readers)),
  ).rejects.toThrow(/requires a migration/);
  expect((await db.getCollectionDefinitions())[0]!.fields!.notes!.encrypted).toBeUndefined();
  expect(await db.getDocument(collection, "a")).toStrictEqual({ notes: "legacy" });
});
