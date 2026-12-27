import { createDecipheriv } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  DuraxisDatabase,
  ReferenceQueryExecutor,
  TransactionConcurrency,
  decodeDocument,
  recordKey,
} from "../../index.js";
import { FieldEncryption } from "../../security/field-encryption.js";
import { decryptField, encryptDocument, FieldMemory } from "../../security/encrypted-document.js";
import { ResourceExhaustedError, ResourceScope } from "../../resources/resource-manager.js";

const location = {
  namespace: "__duraxis/v1",
  collection: "readers",
  recordKey: "r1",
  field: "notes",
};
const plaintext = Buffer.from("Devolução agendada");
const first = Buffer.alloc(32, 1);
const second = Buffer.alloc(32, 2);

describe("field keys in database transactions", () => {
  const readers = {
    name: "readers",
    fields: {
      id: { type: "string", primary: true },
      name: { type: "string" },
      notes: { type: "string", encrypted: { mode: "randomized" } },
    },
    indexes: [],
  } as const;

  it("keeps decrypted values out of index reads, statistics and diagnostics", async () => {
    const storage = new MemoryStorageDriver();
    const notes = "private-reading-list-4827";
    const put = storage.put.bind(storage);
    const writes: string[] = [];
    storage.put = async (key, bytes, options) => {
      writes.push(key);
      expect(key).not.toContain(notes);
      expect(Buffer.from(bytes).includes(Buffer.from(notes))).toBe(false);
      return put(key, bytes, options);
    };
    const db = new DuraxisDatabase({
      storage,
      encryption: { keys: { first } },
      optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: true } },
    });
    try {
      await db.defineCollection({
        ...readers,
        indexes: [{ name: "by_name", field: "name", unique: false }],
      });
      await db.transaction((tx) => tx.insertDocument("readers", { id: "r1", name: "Ada", notes }));
      const raw = await db.snapshot((reader) => reader.get(recordKey("readers", "r1")));
      const { ciphertext } = decodeDocument(raw!).notes as ReturnType<FieldEncryption["encrypt"]>;
      const query = { collection: "readers", decrypt: ["notes"] };
      const metrics: unknown[] = [];
      const result = await db.queryAll(query, { onMetrics: (value) => metrics.push(value) });
      expect(result[0]!.document).toEqual({ name: "Ada", notes });
      expect(metrics.length).toBeGreaterThan(0);
      const indexed = await db.findByIndex("readers", "by_name", "Ada");
      const scanned = await db.scanCollection("readers");
      for (const rows of [indexed, scanned])
        expect(rows.map((row) => row.document)).toEqual([{ name: "Ada" }]);
      const statistics = await db.analyze("readers");
      expect(statistics.fields.find((field) => field.field === "notes")?.valueCounts ?? []).toEqual(
        [],
      );
      expect(writes.some((key) => key.endsWith("/statistics/catalog-v1"))).toBe(true);
      const diagnostics = JSON.stringify([
        statistics,
        metrics,
        db.getMetrics(),
        await db.explain(query),
        await db.verifyIntegrity(),
      ]);
      expect(diagnostics).not.toContain(notes);
      expect(diagnostics).not.toContain(ciphertext);
    } finally {
      await db.close();
    }
  });

  it("does not echo sensitive input in rejected filters or writes", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      encryption: { keys: { first } },
    });
    const notes = "private-reading-list-4827";
    try {
      await db.defineCollection(readers);
      const filter = db.queryAll({
        collection: "readers",
        where: { type: "comparison", field: "notes", operator: "eq", value: notes },
      });
      await expect(filter).rejects.toThrow(/encrypted field/);
      await expect(filter).rejects.not.toThrow(notes);
      const write = db.transaction((tx) =>
        tx.insertDocument("readers", { id: "r1", notes: { text: notes } }),
      );
      await expect(write).rejects.toThrow(/notes/);
      await expect(write).rejects.not.toThrow(notes);
    } finally {
      await db.close();
    }
  });

  it.each([
    ["maxDocumentBytes", "documentBytes"],
    ["maxPendingWriteBytes", "writeBytes"],
  ] as const)("charges the encrypted envelope against %s", async (limit, resource) => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      encryption: { keys: { first } },
      resources: { [limit]: 256 },
    });
    try {
      await db.defineCollection(readers);
      const text = "x".repeat(160);
      const insert = (field: "name" | "notes") =>
        db.transaction((tx) => tx.insertDocument("readers", { id: "a", [field]: text }));
      await expect(insert("notes")).rejects.toMatchObject({ resource, limit: 256 });
      expect(db.getMetrics().resources.current.workingBytes).toBe(0);
      expect(await db.getDocument("readers", "a")).toBeNull();
      await insert("name");
      expect(await db.getDocument("readers", "a")).toEqual({ name: text });
    } finally {
      await db.close();
    }
  });

  it("bounds decrypted results and releases reservations after errors and cancellation", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      encryption: { keys: { first } },
      resources: { maxResultBytes: 80000 },
    });
    const notes = "x".repeat(64000);
    const query = { collection: "readers", decrypt: true } as const;
    const working = () => db.getMetrics().resources.current.workingBytes;
    try {
      await db.defineCollection(readers);
      await db.transaction(async (tx) => {
        for (const id of ["a", "b"]) await tx.insertDocument("readers", { id, notes });
      });
      const error = { resource: "resultBytes", limit: 80000 };
      await expect(db.queryAll(query)).rejects.toMatchObject(error);
      expect(working()).toBe(0);
      await expect(db.queryPage({ ...query, limit: 2 })).rejects.toMatchObject(error);
      expect(working()).toBe(0);
      const controller = new AbortController();
      const decrypt = vi.spyOn(FieldEncryption.prototype, "decrypt");
      try {
        const stream = db.query(query, { signal: controller.signal })[Symbol.asyncIterator]();
        expect((await stream.next()).value.document.notes).toBe(notes);
        controller.abort(new Error("stop reading"));
        await expect(stream.next()).rejects.toThrow("stop reading");
        await expect.poll(working).toBe(0);
        expect(decrypt).toHaveBeenCalledTimes(1);
      } finally {
        decrypt.mockRestore();
      }
      expect((await db.queryAll({ ...query, limit: 1 }))[0]!.document.notes).toBe(notes);
      expect(working()).toBe(0);
    } finally {
      await db.close();
    }
  });

  it("rejects insufficient field memory before invoking the cipher", () => {
    const encryption = new FieldEncryption({ first }, location.namespace);
    const notes = "x".repeat(8192);
    const value = encryption.encrypt(location, Buffer.from(JSON.stringify(notes)));
    const scope = new ResourceScope({ workingBytes: 4096 });
    const memory = new FieldMemory(scope, 64);
    const encrypt = vi.spyOn(encryption, "encrypt");
    const decrypt = vi.spyOn(encryption, "decrypt");
    try {
      expect(() =>
        encryptDocument(encryption, memory, location.namespace, readers, "r1", { notes }, 65536),
      ).toThrow(ResourceExhaustedError);
      expect(() =>
        decryptField(encryption, memory, location.namespace, "readers", "r1", "notes", value),
      ).toThrow(ResourceExhaustedError);
      expect(encrypt).not.toHaveBeenCalled();
      expect(decrypt).not.toHaveBeenCalled();
    } finally {
      memory.release();
      encryption.close();
      scope.close();
    }
  });

  it("reserves the expanded JSON tree before parsing decrypted fields", () => {
    const encryption = new FieldEncryption({ first }, location.namespace);
    const scope = new ResourceScope({ workingBytes: 65536 });
    const memory = new FieldMemory(scope, 64);
    const encode = (input: unknown) =>
      encryption.encrypt(location, Buffer.from(JSON.stringify(input)));
    const read = (value: ReturnType<typeof encode>) =>
      decryptField(encryption, memory, location.namespace, "readers", "r1", "notes", value);
    const dense = encode(Array.from({ length: 1000 }, () => ({})));
    const text = { text: '",[{\\'.repeat(400) };
    const literal = encode(text);
    const parse = vi.spyOn(JSON, "parse");
    try {
      expect(() => read(dense)).toThrow(ResourceExhaustedError);
      expect(parse).not.toHaveBeenCalled();
      expect(read(literal)).toStrictEqual(text);
    } finally {
      parse.mockRestore();
      memory.release();
      encryption.close();
      scope.close();
    }
  });

  it("accounts for decrypted fields until a stream releases its row", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      encryption: { keys: { first } },
    });
    const notes = "x".repeat(64000);
    try {
      await db.defineCollection(readers);
      await db.transaction((tx) => tx.insertDocument("readers", { id: "a", notes }));
      let peak = 0;
      for await (const row of db.query(
        { collection: "readers", decrypt: true },
        {
          onMetrics: (metrics) => {
            peak = metrics.peakWorkingBytes;
          },
        },
      )) {
        expect(row.document.notes).toBe(notes);
        expect(db.getMetrics().resources.current.workingBytes).toBeGreaterThanOrEqual(
          notes.length * 2,
        );
        break;
      }
      expect(peak).toBeGreaterThan(notes.length * 2);
      expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    } finally {
      await db.close();
    }
  });

  it("isolates concurrent databases using the same key identifier", async () => {
    const open = (key: Buffer) =>
      new DuraxisDatabase({
        storage: new MemoryStorageDriver(),
        encryption: { keys: { personal: key } },
      });
    const a = open(first);
    const b = open(second);
    const query = { collection: "readers", decrypt: true } as const;
    const write = async (db: DuraxisDatabase, notes: string) => {
      await db.defineCollection(readers);
      await db.transaction((tx) => tx.insertDocument("readers", { id: "a", notes }));
    };
    try {
      await Promise.all([write(a, "first"), write(b, "second")]);
      const [left, right] = await Promise.all([a.queryAll(query), b.queryAll(query)]);
      expect(left[0]!.document).toEqual({ notes: "first" });
      expect(right[0]!.document).toEqual({ notes: "second" });
      await a.close();
      expect((await b.queryAll(query))[0]!.document).toEqual({ notes: "second" });
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  });

  it.each(["missing", "", "   ", " first ", "toString", null, 0, false])(
    "rejects activeKeyId %j before claiming storage",
    async (activeKeyId) => {
      const storage = new MemoryStorageDriver();
      const encryption = { keys: { first, second }, activeKeyId: activeKeyId as string };
      expect(() => new DuraxisDatabase({ storage, encryption })).toThrow(
        /Invalid active field encryption key/,
      );
      const db = new DuraxisDatabase({ storage, encryption: { keys: { first, second } } });
      await db.close();
    },
  );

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
      await expect(
        db.transaction(async (tx) => tx.defineCollections([named("missing")])),
      ).rejects.toThrow(/Missing field encryption key for readers.notes/);
      await expect(
        db.transaction(async (tx) => tx.defineCollection(readers), {
          concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
        }),
      ).rejects.toThrow(/Unsupported pessimistic transaction operation/);
      expect(await db.getCollectionDefinitions()).toHaveLength(0);
      await db.defineCollections([readers, { ...named("second"), name: "staff" }]);
      expect(await db.getCollectionDefinitions()).toHaveLength(2);
    } finally {
      await db.close();
    }
  });
  it("rejects existing plaintext even when it was an undeclared field", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      encryption: { keys: { first } },
    });
    try {
      await db.defineCollection({ ...readers, fields: { id: readers.fields.id } });
      await db.transaction((tx) => tx.insertDocument("readers", { id: "r1", notes: "legacy" }));
      await expect(
        db.transaction(async (tx) => tx.alterCollection("readers", readers)),
      ).rejects.toThrow(/migration/);
      expect(await db.getDocument("readers", "r1")).toEqual({ notes: "legacy" });
    } finally {
      await db.close();
    }
  });

  it("requires configured keys again when reopening an encrypted catalog", async () => {
    const storage = new MemoryStorageDriver();
    const writer = new DuraxisDatabase({ storage, encryption: { keys: { first } } });
    try {
      await writer.defineCollection(readers);
    } finally {
      await writer.close();
    }
    const reader = new DuraxisDatabase({ storage });
    try {
      await expect(reader.queryAll({ collection: "readers" })).rejects.toThrow(
        /Missing field encryption key/,
      );
    } finally {
      await reader.close();
    }
  });

  it("encrypts a new field, including null, without publishing aborted writes", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      encryption: { keys: { first, second } },
    });
    const key = recordKey("readers", "r1");
    const schema = {
      ...readers,
      fields: {
        ...readers.fields,
        notes: {
          ...readers.fields.notes,
          nullable: true,
          encrypted: { mode: "randomized" as const, keyId: "second" },
        },
      },
    };
    try {
      await db.defineCollection({ ...readers, fields: { id: readers.fields.id } });
      await db.transaction((tx) => tx.insertDocument("readers", { id: "r1" }));
      await db.transaction(async (tx) => tx.alterCollection("readers", schema));
      await db.transaction((tx) => tx.updateDocument("readers", "r1", { notes: null }));
      const before = await db.snapshot((reader) => reader.get(key));
      expect(decodeDocument(before!).notes).toMatchObject({ keyId: "second", version: 1 });
      expect(
        (await db.queryAll({ collection: "readers", decrypt: true }))[0]!.document,
      ).toStrictEqual({ notes: null });
      await expect(
        db.transaction(async (tx) => {
          await tx.updateDocument("readers", "r1", { notes: "discard" });
          throw new Error("rollback");
        }),
      ).rejects.toThrow(/rollback/);
      expect(await db.snapshot((reader) => reader.get(key))).toEqual(before);
      await expect(
        db.transaction(async (tx) => tx.alterCollection("readers", readers)),
      ).rejects.toThrow(/migration/);
    } finally {
      await db.close();
    }
  });

  it("decrypts only selected fields on pending writes and cursor pages", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      encryption: { keys: { first, second } },
    });
    const profile = { type: "json", encrypted: { mode: "randomized", keyId: "second" } } as const;
    const query = { collection: "readers", limit: 1, decrypt: ["notes"] } as const;
    try {
      await db.defineCollection({ ...readers, fields: { ...readers.fields, profile } });
      await db.transaction(async (tx) => {
        for (const id of ["a", "b"])
          await tx.insertDocument("readers", {
            id,
            name: id,
            notes: "private-" + id,
            profile: { id },
          });
        expect((await tx.queryPage(query)).rows[0]!.document).toStrictEqual({
          name: "a",
          notes: "private-a",
        });
      });
      const page = await db.queryPage(query);
      expect(page.rows[0]!.document).toStrictEqual({ name: "a", notes: "private-a" });
      expect(page.nextCursor).toBeTruthy();
      const cursor = page.nextCursor!;
      expect((await db.queryPage({ ...query, cursor })).rows[0]!.document).toStrictEqual({
        name: "b",
        notes: "private-b",
      });
      await expect(db.queryPage({ ...query, cursor, decrypt: true })).rejects.toThrow(/cursor/i);
      expect(
        (await db.queryAll({ ...query, projection: ["profile"], decrypt: true }))[0]!.document,
      ).toStrictEqual({ profile: { id: "a" } });
      expect((await db.queryAll({ ...query, decrypt: true }))[0]!.document).toStrictEqual({
        name: "a",
        notes: "private-a",
        profile: { id: "a" },
      });
      expect((await db.queryAll({ ...query, decrypt: [] }))[0]!.document).toStrictEqual({
        name: "a",
      });
      for (const decrypt of [["name"], ["missing"], ["notes", "notes"]])
        await expect(db.queryAll({ ...query, decrypt })).rejects.toThrow(/decrypt/i);
    } finally {
      await db.close();
    }
  });

  it("isolates an explicit decrypt request from other reads on the same context", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      encryption: { keys: { first } },
    });
    try {
      await db.defineCollection(readers);
      await db.transaction(async (tx) => {
        await tx.insertDocument("readers", { id: "a", notes: "private" });
        const context = tx.createQueryContext();
        try {
          for await (const row of new ReferenceQueryExecutor().execute(context, {
            collection: "readers",
            decrypt: true,
          })) {
            expect(row.document).toStrictEqual({ notes: "private" });
            expect(await context.getDocument("readers", "a")).toStrictEqual({});
            break;
          }
          expect(await context.getDocument("readers", "a")).toStrictEqual({});
        } finally {
          context.close();
        }
      });
    } finally {
      await db.close();
    }
  });

  it.each(["json", "segmented"] as const)(
    "decrypts only requested projected values with %s records",
    async (recordFormat) => {
      const db = new DuraxisDatabase({
        storage: new MemoryStorageDriver(),
        recordFormat,
        encryption: { keys: { first } },
        optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false } },
      });
      const decrypt = vi.spyOn(FieldEncryption.prototype, "decrypt");
      try {
        await db.defineCollection({
          ...readers,
          fields: { ...readers.fields, address: readers.fields.notes },
        });
        await db.transaction((tx) =>
          tx.insertDocument("readers", {
            id: "r1",
            name: "Ada",
            notes: "reserved",
            address: "x".repeat(120000),
          }),
        );
        const query = { collection: "readers" };
        const publicRows = await db.queryAll({ ...query, projection: ["name"], decrypt: true });
        expect(publicRows[0]!.document).toEqual({ name: "Ada" });
        const hidden = await db.queryAll({ ...query, projection: ["notes"] });
        expect(hidden[0]!.document).toEqual({});
        expect(decrypt).not.toHaveBeenCalled();
        const selected = await db.queryAll({ ...query, projection: ["notes"], decrypt: true });
        expect(selected[0]!.document).toEqual({ notes: "reserved" });
        expect(decrypt).toHaveBeenCalledTimes(1);
        expect(decrypt.mock.calls[0]![0].field).toBe("notes");
      } finally {
        decrypt.mockRestore();
        await db.close();
      }
    },
  );

  it("skips authentication for excluded fields and pagination lookahead", async () => {
    const storage = new MemoryStorageDriver();
    const writer = new DuraxisDatabase({ storage, encryption: { keys: { first } } });
    try {
      await writer.defineCollection(readers);
      await writer.transaction(async (tx) => {
        await tx.insertDocument("readers", { id: "a", name: "Ada" });
        await tx.insertDocument("readers", { id: "b", name: "Grace", notes: "sensitive" });
      });
    } finally {
      await writer.close();
    }
    const db = new DuraxisDatabase({ storage, encryption: { keys: { first: second } } });
    try {
      const query = { collection: "readers", decrypt: true } as const;
      const page = await db.queryPage({ ...query, limit: 1 });
      expect(page.nextCursor).toBeTruthy();
      expect(page.rows[0]!.document).toStrictEqual({ name: "Ada" });
      expect(await db.queryAll({ ...query, projection: ["name"] })).toHaveLength(2);
      await expect(db.queryAll(query)).rejects.toThrow(/authenticate/);
      expect(db.getMetrics().resources.current.workingBytes).toBe(0);
      expect((await db.queryAll({ collection: "readers" }))[1]!.document).toStrictEqual({
        name: "Grace",
      });
    } finally {
      await db.close();
    }
  });

  it.each(["json", "segmented"] as const)(
    "persists randomized fields across %s reopen and partial updates",
    async (recordFormat) => {
      const storage = new MemoryStorageDriver();
      const put = storage.put.bind(storage);
      let writes = 0;
      storage.put = async (key, bytes, options) => {
        writes++;
        expect(Buffer.from(bytes).includes(plaintext)).toBe(false);
        return put(key, bytes, options);
      };
      const open = () =>
        new DuraxisDatabase({ storage, recordFormat, encryption: { keys: { first } } });
      let db = open();
      const key = recordKey("readers", "r1");
      const stored = async () => {
        const raw = await db.snapshot((reader) => reader.get(key));
        expect(Buffer.from(raw!).includes(plaintext)).toBe(false);
        return decodeDocument(raw!).notes as ReturnType<FieldEncryption["encrypt"]>;
      };
      try {
        await db.defineCollection(readers);
        const input = { id: "r1", name: "Ada", notes: plaintext.toString() };
        await db.transaction(async (tx) => {
          expect((await tx.insertDocument("readers", input)).document).toEqual({ name: "Ada" });
          expect(await tx.getDocument("readers", "r1")).toEqual({ name: "Ada" });
        });
        const value = await stored();
        expect(writes).toBeGreaterThan(0);
        expect(value).toMatchObject({ version: 1, keyId: "first" });
        expect(
          new FieldEncryption({ first }, location.namespace)
            .decrypt({ ...location, recordKey: key }, value)
            .toString(),
        ).toBe(JSON.stringify(input.notes));
        await db.close();
        db = open();
        expect(
          (
            await db.queryAll({ collection: "readers", projection: ["notes"], decrypt: ["notes"] })
          )[0]!.document,
        ).toStrictEqual({ notes: input.notes });
        expect(
          (await db.queryAll({ collection: "readers", projection: ["notes", "name"] }))[0]!
            .document,
        ).toStrictEqual({ name: "Ada" });
        expect((await db.queryAll({ collection: "readers" }))[0]!.document).toEqual({
          name: "Ada",
        });
        await db.transaction((tx) => tx.updateDocument("readers", "r1", { name: "Grace" }));
        expect(await stored()).toEqual(value);
        expect(await db.getDocument("readers", "r1")).toEqual({ name: "Grace" });
        await db.transaction((tx) => tx.upsertDocument("readers", { id: "r1", notes: "changed" }));
        expect((await stored()).ciphertext).not.toBe(value.ciphertext);
        const updated = await db.transaction((tx) =>
          tx.updateByIds("readers", ["r1"], { notes: "batch" }, { returning: "entities" }),
        );
        expect(updated.modifiedCount).toBe(1);
        expect(updated.entities?.[0]?.document).toEqual({ name: "Grace" });
        await db.verifyIntegrity();
      } finally {
        await db.close();
      }
    },
  );
});

describe("randomized field encryption", () => {
  it("clears the decipher output after parsing and after failed authentication", () => {
    const encryption = new FieldEncryption({ first }, location.namespace);
    const scope = new ResourceScope({});
    const memory = new FieldMemory(scope, 64);
    const expected = Buffer.from(JSON.stringify("reserved"));
    const value = encryption.encrypt(location, expected);
    const prototype = Object.getPrototypeOf(
      createDecipheriv("aes-256-gcm", first, Buffer.alloc(12)),
    );
    const update = vi.spyOn(prototype, "update");
    try {
      expect(
        decryptField(encryption, memory, location.namespace, "readers", "r1", "notes", value),
      ).toBe("reserved");
      expect(() => encryption.decrypt({ ...location, field: "other" }, value)).toThrow(
        /authenticate/,
      );
      expect(update).toHaveBeenCalledTimes(2);
      for (const result of update.mock.results)
        expect(result.value).toEqual(Buffer.alloc(expected.length));
    } finally {
      update.mockRestore();
      memory.release();
      scope.close();
      encryption.close();
    }
  });

  it("persists the resolved key and uses a fresh nonce for each write", () => {
    const writer = new FieldEncryption({ first, second }, location.namespace);
    const a = writer.encrypt(location, plaintext);
    const b = writer.encrypt(location, plaintext);
    expect(a).toMatchObject({ version: 1, keyId: "first" });
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    const reader = new FieldEncryption({ second, first }, location.namespace);
    expect(reader.decrypt(location, JSON.parse(JSON.stringify(a)))).toEqual(plaintext);
    const explicit = writer.encrypt(location, plaintext, "second");
    expect(explicit.keyId).toBe("second");
    expect(reader.decrypt(location, explicit)).toEqual(plaintext);
  });

  it("binds each value to its collection, record, field and key identifier", () => {
    const encryption = new FieldEncryption({ first, alias: first }, location.namespace);
    const value = encryption.encrypt(location, plaintext);
    for (const change of [
      { namespace: "tenant2" },
      { collection: "staff" },
      { recordKey: "r2" },
      { field: "address" },
    ])
      expect(() => encryption.decrypt({ ...location, ...change }, value)).toThrow(/authenticate/);
    expect(() => encryption.decrypt(location, { ...value, keyId: "alias" })).toThrow(
      /authenticate/,
    );
  });

  it("rejects an unknown format, malformed data and modified ciphertext", () => {
    const encryption = new FieldEncryption({ first }, location.namespace);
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
    expect(() => new FieldEncryption({}, location.namespace)).toThrow(/requires a key/);
    expect(
      () => new FieldEncryption({ first, second: Buffer.alloc(31) }, location.namespace),
    ).toThrow(/Invalid/);
    expect(() => new FieldEncryption({ " ": first }, location.namespace)).toThrow(/Invalid/);
    const encryption = new FieldEncryption({ first }, location.namespace);
    expect(() => encryption.encrypt(location, plaintext, "missing")).toThrow(/Missing/);
    const value = encryption.encrypt(location, plaintext);
    expect(() =>
      new FieldEncryption({ second }, location.namespace).decrypt(location, value),
    ).toThrow(/Missing/);
    expect(() =>
      new FieldEncryption({ first: second }, location.namespace).decrypt(location, value),
    ).toThrow(/authenticate/);
  });

  it("owns its key copies and releases them on close", () => {
    const key = Buffer.from(first);
    const encryption = new FieldEncryption({ key }, location.namespace);
    key.fill(3);
    const value = encryption.encrypt(location, plaintext);
    expect(
      new FieldEncryption({ key: first }, location.namespace).decrypt(location, value),
    ).toEqual(plaintext);
    encryption.close();
    expect(key).toEqual(Buffer.alloc(32, 3));
    expect(() => encryption.encrypt(location, plaintext)).toThrow(/Missing/);
    expect(() => encryption.decrypt(location, value)).toThrow(/Missing/);
  });
});
