import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { expect, it, onTestFinished, vi } from "vitest";
import { decodeDocument, DuraxisDatabase, recordKey, ResourceExhaustedError } from "../../index.js";
import { FieldEncryption } from "../../security/field-encryption.js";

const keys = { old: Buffer.alloc(32, 1), current: Buffer.alloc(32, 2) };
const cursorEncryption = { activeKeyId: "scan", keys: { scan: Buffer.alloc(32, 3) } };

async function fixture() {
  const storage = new MemoryStorageDriver();
  const open = (activeKeyId = "current", ring = keys) => {
    const db = new DuraxisDatabase({
      storage,
      cursorEncryption,
      encryption: { keys: ring, activeKeyId },
    });
    onTestFinished(() => db.close());
    return db;
  };
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const seed = open("old");
  await seed.defineCollection({
    name: "readers",
    fields: {
      id: { type: "string", primary: true },
      name: { type: "string", unique: true },
      notes: { type: "string", encrypted: { mode: "randomized" } },
      fixed: { type: "string", encrypted: { mode: "randomized", keyId: "old" } },
    },
    indexes: [],
  });
  await seed.transaction(async (tx) => {
    for (const id of ["a", "b"])
      await tx.insertDocument("readers", { id, name: id, notes: "secret", fixed: "pinned" });
  });
  await seed.close();
  const db = open();
  const raw = async (id: string) =>
    decodeDocument((await db.snapshot((reader) => reader.get(recordKey("readers", id))))!);
  return { storage, db, raw, open };
}

it("rewrites only default fields and verifies current references in bounded batches", async () => {
  const { db, raw } = await fixture();
  const before = await raw("a");
  const first = await db.rotateEncryptionKey("old", { maxRecords: 1 });
  expect(first).toMatchObject({ complete: false, rotatedFields: 1, references: null });
  const after = await raw("a");
  expect(after.notes).toMatchObject({ keyId: "current" });
  expect(after.notes).not.toMatchObject({ nonce: (before.notes as { nonce: string }).nonce });
  expect(after.fixed).toStrictEqual(before.fixed);
  expect((await raw("b")).notes).toMatchObject({ keyId: "old" });
  let batch = first;
  for (let i = 0; !batch.complete && i < 3; i++)
    batch = await db.rotateEncryptionKey("old", {
      maxRecords: 1,
      continuation: batch.continuation,
    });
  expect(batch).toMatchObject({
    complete: true,
    continuation: null,
    references: { defaultFields: 0, explicitFields: 2, schemaReferences: 1 },
  });
  expect(batch.references).toEqual(await db.inspectEncryptionKeyReferences("old"));
  expect(
    (
      await db.queryAll({
        collection: "readers",
        decrypt: true,
        where: { type: "comparison", field: "name", operator: "eq", value: "a" },
      })
    )[0]?.document,
  ).toMatchObject({ notes: "secret", fixed: "pinned" });
  expect((await db.rotateEncryptionKey("old")).rotatedFields).toBe(0);
  expect(await raw("a")).toStrictEqual(after);
  await db.verifyIntegrity();
});

it("rejects stale, altered, inspection and changed-keyring continuations", async () => {
  const { db, open } = await fixture();
  const scan = await db.inspectEncryptionKeyReferences("old", { maxRecords: 1 });
  await expect(
    db.rotateEncryptionKey("old", { continuation: scan.continuation! }),
  ).rejects.toThrow();
  const first = await db.rotateEncryptionKey("old", { maxRecords: 1 });
  const continuation = first.continuation!;
  await expect(
    db.rotateEncryptionKey("old", { continuation: continuation + "x" }),
  ).rejects.toThrow();
  await expect(db.inspectEncryptionKeyReferences("old", { continuation })).rejects.toThrow();
  await expect(
    open("current", { ...keys, old: Buffer.alloc(32, 4) }).rotateEncryptionKey("old", {
      continuation,
    }),
  ).rejects.toThrow(/continuation/);
  await db.transaction((tx) => tx.updateDocument("readers", "a", { name: "changed" }));
  await expect(db.rotateEncryptionKey("old", { continuation })).rejects.toThrow(/continuation/);
});

it("rolls back a staged record after authentication failure and clears plaintext buffers", async () => {
  const { db, raw } = await fixture();
  const before = await raw("a");
  const original = FieldEncryption.prototype.decrypt;
  const buffers: Buffer[] = [];
  vi.spyOn(FieldEncryption.prototype, "decrypt").mockImplementation(function (
    this: FieldEncryption,
    location,
    value,
  ) {
    const bytes = original.call(
      this,
      location,
      location.recordKey === recordKey("readers", "b") ? { ...value, tag: "invalid" } : value,
    );
    buffers.push(bytes);
    return bytes;
  });
  await expect(db.rotateEncryptionKey("old")).rejects.toThrow(/encrypted field/i);
  expect(buffers.length).toBeGreaterThan(0);
  for (const bytes of buffers) expect(bytes).toEqual(Buffer.alloc(bytes.length));
  expect(await raw("a")).toStrictEqual(before);
});

it("rejects invalid inputs, missing exclusive ownership and constrained scans without publishing", async () => {
  const { db, storage, raw } = await fixture();
  const before = await raw("a");
  await expect(db.rotateEncryptionKey("current")).rejects.toThrow(/active key/);
  await expect(db.rotateEncryptionKey("unknown")).rejects.toThrow(/Missing/);
  await expect(db.rotateEncryptionKey("old", { maxRecords: 0 })).rejects.toThrow(RangeError);
  await expect(db.rotateEncryptionKey("old", { maxWorkingBytes: 1 })).rejects.toThrow(
    ResourceExhaustedError,
  );
  await expect(db.rotateEncryptionKey("old", { maxReads: 1 })).rejects.toThrow(
    ResourceExhaustedError,
  );
  await db.transaction(async () => {
    await expect(db.rotateEncryptionKey("old")).rejects.toThrow(/exclusive/);
  });
  Object.defineProperty(storage, "verifyExclusiveOwnership", { value: undefined });
  await expect(db.rotateEncryptionKey("old")).rejects.toThrow(/ownership/);
  expect(await raw("a")).toStrictEqual(before);
});

it("rechecks inactivity after ownership verification", async () => {
  const { db, open, storage } = await fixture();
  const other = open();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let running: Promise<void> | undefined;
  vi.spyOn(storage, "verifyExclusiveOwnership").mockImplementationOnce(async () => {
    running = other.transaction(() => wait);
  });
  try {
    await expect(db.rotateEncryptionKey("old")).rejects.toThrow(/exclusive/);
  } finally {
    release();
    await running;
  }
});

it("blocks another instance and rolls back when cancelled before publication", async () => {
  const { db, open, storage, raw } = await fixture();
  const other = open();
  const before = await raw("a");
  const stop = new AbortController();
  const reason = new Error("stop rotation");
  const check = storage.verifyExclusiveOwnership.bind(storage);
  vi.spyOn(storage, "verifyExclusiveOwnership")
    .mockImplementationOnce(check)
    .mockImplementationOnce(async () => {
      await expect(other.transaction(() => {})).rejects.toThrow(/exclusive/);
      await expect(other.rotateEncryptionKey("old")).rejects.toThrow(/exclusive/);
      stop.abort(reason);
    });
  await expect(db.rotateEncryptionKey("old", { signal: stop.signal })).rejects.toBe(reason);
  expect(await raw("a")).toStrictEqual(before);
  expect((await other.inspectEncryptionKeyReferences("old")).defaultFields).toBe(2);
});

it("preserves an unknown commit outcome and skips the published value on restart", async () => {
  const { db, storage, raw } = await fixture();
  const put = storage.put.bind(storage);
  let lost = false;
  vi.spyOn(storage, "put").mockImplementation(async (key, data, options) => {
    const result = await put(key, data, options);
    if (!lost && key.endsWith("/manifest") && result.success) {
      lost = true;
      throw new Error("lost response");
    }
    return result;
  });
  const error = await db.rotateEncryptionKey("old", { maxRecords: 1 }).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toMatchObject({
    name: "CommitOutcomeUnknownError",
    transactionId: expect.any(String),
  });
  expect(await db.resolveCommitOutcome((error as { transactionId: string }).transactionId)).toBe(
    "COMMITTED",
  );
  const committed = await raw("a");
  expect(committed.notes).toMatchObject({ keyId: "current" });
  expect((await db.rotateEncryptionKey("old")).rotatedFields).toBe(1);
  expect(await raw("a")).toStrictEqual(committed);
});

it("fails explicitly on a verification read error and resumes the same verification", async () => {
  const { db, storage } = await fixture();
  const first = await db.rotateEncryptionKey("old");
  expect(first).toMatchObject({ complete: false, rotatedFields: 2, references: null });
  const options = { continuation: first.continuation! };
  vi.spyOn(storage, "get").mockRejectedValueOnce(new Error("verification read failed"));
  await expect(db.rotateEncryptionKey("old", options)).rejects.toThrow(/verification read failed/);
  expect(await db.rotateEncryptionKey("old", options)).toMatchObject({
    complete: true,
    rotatedFields: 0,
    references: { defaultFields: 0 },
  });
});

it("rejects verification if a persisted default field still uses the source key", async () => {
  const { db } = await fixture();
  // Simulate a writer that reported success but persisted one value under the old key.
  const encrypt = FieldEncryption.prototype.encrypt;
  vi.spyOn(FieldEncryption.prototype, "encrypt").mockImplementationOnce(function (
    this: FieldEncryption,
    location,
    plaintext,
  ) {
    return encrypt.call(this, location, plaintext, "old");
  });
  const batch = await db.rotateEncryptionKey("old");
  expect((await db.inspectEncryptionKeyReferences("old")).defaultFields).toBe(1);
  await expect(
    db.rotateEncryptionKey("old", { continuation: batch.continuation! }),
  ).rejects.toThrow(/remaining default fields/);
  expect((await db.rotateEncryptionKey("old")).rotatedFields).toBe(1);
});

it("authenticates already rotated fields before skipping them on restart", async () => {
  const { db, open } = await fixture();
  await db.rotateEncryptionKey("old", { maxRecords: 1 });
  const wrong = open("current", { ...keys, current: Buffer.alloc(32, 9) });
  await expect(wrong.rotateEncryptionKey("old")).rejects.toThrow(/authenticate/);
  expect((await db.inspectEncryptionKeyReferences("old")).defaultFields).toBe(1);
});

it("releases reservations and rolls back if the final ownership check fails", async () => {
  const { db, storage, raw } = await fixture();
  const before = await raw("a");
  const usage = () => {
    const { workingBytes, pendingOperations, snapshots, transactions, writes, writeBytes } =
      db.getMetrics().resources.current;
    return [workingBytes, pendingOperations, snapshots, transactions, writes, writeBytes].map(
      (value) => value ?? 0,
    );
  };
  const baseline = usage();
  const verify = storage.verifyExclusiveOwnership.bind(storage);
  vi.spyOn(storage, "verifyExclusiveOwnership")
    .mockImplementationOnce(verify)
    .mockRejectedValueOnce(new Error("lost ownership"));
  await expect(db.rotateEncryptionKey("old")).rejects.toThrow("lost ownership");
  expect(usage()).toEqual(baseline);
  expect(await raw("a")).toStrictEqual(before);
});

it.each(["json", "binary", "segmented"] as const)(
  "preserves automatic fields and JSON values on %s records",
  async (physicalCodec) => {
    const storage = new MemoryStorageDriver();
    const open = (activeKeyId: string) =>
      new DuraxisDatabase({ storage, physicalCodec, encryption: { keys, activeKeyId } });
    let db = open("old");
    try {
      await db.defineCollection({
        name: "entries",
        fields: {
          id: { type: "string", primary: true },
          updated: { type: "date", default: { kind: "now" }, onUpdate: { kind: "now" } },
          detail: { type: "json", encrypted: { mode: "randomized" } },
          note: { type: "string", encrypted: { mode: "randomized" } },
        },
        indexes: [],
      });
      await db.transaction((tx) =>
        tx.insertDocument("entries", { id: "a", detail: { items: [1, "a"] }, note: "original" }),
      );
      const read = () => db.queryAll({ collection: "entries", decrypt: true });
      const before = await read();
      await db.close();
      db = open("current");
      const batch = await db.rotateEncryptionKey("old");
      expect(batch.rotatedFields).toBe(2);
      expect(
        (await db.rotateEncryptionKey("old", { continuation: batch.continuation! })).complete,
      ).toBe(true);
      expect(await read()).toStrictEqual(before);
      await db.verifyIntegrity();
    } finally {
      await db.close();
    }
  },
);
