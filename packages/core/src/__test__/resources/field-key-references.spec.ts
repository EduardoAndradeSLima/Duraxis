import { assert, expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase, recordKey } from "../../index.js";
import { createPhysicalStorage } from "../../physical/composition/physical-storage-factory.js";
import { decodeInspectionCursor, encodeInspectionCursor } from "../../query/model/cursor.js";
import { ResourceExhaustedError, ResourceScope } from "../../resources/resource-manager.js";
import { countFieldKeyReferences, FieldMemory } from "../../security/encrypted-document.js";
import { FieldEncryption } from "../../security/field-encryption.js";

const schema = {
  name: "readers",
  fields: {
    notes: { type: "string", encrypted: { mode: "randomized" } },
    code: { type: "string", encrypted: { mode: "randomized", keyId: "old" } },
    other: { type: "string", encrypted: { mode: "randomized" } },
  },
  indexes: [],
} as const;

it("counts authenticated values by schema policy after the default key changes", () => {
  const encryption = new FieldEncryption(
    { old: Buffer.alloc(32, 1), current: Buffer.alloc(32, 2) },
    "library",
    "current",
  );
  const scope = new ResourceScope({ workingBytes: 65536 });
  const memory = new FieldMemory(scope, 16);
  const key = recordKey(schema.name, "a");
  const field = (name: string, id: string) =>
    encryption.encrypt(
      { namespace: encryption.namespace, collection: schema.name, recordKey: key, field: name },
      Buffer.from('"test"'),
      id,
    );
  try {
    const notes = field("notes", "old");
    const code = field("code", "old");
    const other = field("other", "current");
    const decrypt = vi.spyOn(encryption, "decrypt");
    const count = (document: Record<string, unknown>) =>
      countFieldKeyReferences(encryption, memory, schema, key, document, "old");
    expect(count({ notes, code, other })).toEqual({ defaultFields: 1, explicitFields: 1 });
    expect(decrypt).toHaveReturnedTimes(3);
    for (const result of decrypt.mock.results) {
      if (result.type === "return") {
        expect(result.value.length).toBeGreaterThan(0);
        expect(result.value).toEqual(Buffer.alloc(result.value.length));
      }
    }
    decrypt.mockRestore();
    expect(count({ other })).toEqual({ defaultFields: 0, explicitFields: 0 });
    expect(count({ notes, other: field("other", "old") })).toEqual({
      defaultFields: 2,
      explicitFields: 0,
    });
    expect(() => count({ notes, other: code })).toThrow(
      "Could not authenticate encrypted field: other",
    );
    expect(() => count({ notes: { ...notes, keyId: "current" } })).toThrow(
      "Could not authenticate encrypted field: notes",
    );
  } finally {
    memory.release();
    scope.close();
    encryption.close();
  }
});

it("rejects a missing historical key even when inspecting a different key", async () => {
  const storage = new MemoryStorageDriver();
  const old = Buffer.alloc(32, 1);
  const current = Buffer.alloc(32, 2);
  let db = new DuraxisDatabase({ storage, encryption: { keys: { old } } });
  try {
    await db.defineCollection({
      name: "readers",
      fields: { id: { type: "string", primary: true }, notes: schema.fields.notes },
      indexes: [],
    });
    await db.transaction((tx) => tx.insertDocument("readers", { id: "a", notes: "before" }));
    await db.close();

    db = new DuraxisDatabase({ storage, encryption: { keys: { current } } });
    await expect(db.inspectEncryptionKeyReferences("current")).rejects.toThrow(
      /^Missing field encryption key$/,
    );
    expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
    await db.close();

    db = new DuraxisDatabase({
      storage,
      encryption: { keys: { current, old }, activeKeyId: "current" },
    });
    await expect(db.inspectEncryptionKeyReferences("old")).resolves.toEqual({
      defaultFields: 1,
      explicitFields: 0,
      schemaReferences: 0,
      isActiveKey: false,
      complete: true,
      continuation: null,
    });
  } finally {
    await db.close();
  }
});

it("rejects resumption after removing a historical key used only by an earlier batch", async () => {
  const options = {
    storage: new MemoryStorageDriver(),
    cursorEncryption: { activeKeyId: "scan", keys: { scan: Buffer.alloc(32, 3) } },
  };
  const old = Buffer.alloc(32, 1);
  const current = Buffer.alloc(32, 2);
  const open = (keys: Record<string, Buffer>, activeKeyId = "current") =>
    new DuraxisDatabase({ ...options, encryption: { keys, activeKeyId } });

  let db = open({ old }, "old");
  try {
    await db.defineCollection({
      name: "readers",
      fields: { id: { type: "number", primary: true }, notes: schema.fields.notes },
      indexes: [],
    });
    await db.transaction((tx) => tx.insertDocument("readers", { id: 1, notes: "before" }));
    await db.close();

    db = open({ old, current });
    await db.transaction((tx) => tx.insertDocument("readers", { id: 2, notes: "after" }));
    const full = await db.inspectEncryptionKeyReferences("current");
    const first = await db.inspectEncryptionKeyReferences("current", { maxRecords: 1 });
    assert(!first.complete);
    expect(first.defaultFields).toBe(0);
    const resume = { continuation: first.continuation };
    await db.close();

    db = open({ current });
    await expect(db.inspectEncryptionKeyReferences("current")).rejects.toThrow(
      "Missing field encryption key",
    );
    await expect(db.inspectEncryptionKeyReferences("current", resume)).rejects.toThrow(
      "does not match",
    );
    expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
    await db.close();

    db = open({ current, old: Buffer.alloc(32, 4) });
    await expect(db.inspectEncryptionKeyReferences("current", resume)).rejects.toThrow(
      "does not match",
    );
    await db.close();

    db = open({ current, old }, "old");
    await expect(db.inspectEncryptionKeyReferences("current", resume)).rejects.toThrow(
      "does not match",
    );
    await db.close();

    db = open({ current, old, extra: Buffer.alloc(32, 5) });
    await expect(db.inspectEncryptionKeyReferences("current", resume)).rejects.toThrow(
      "does not match",
    );
    await db.close();

    db = open({ current, old });
    await expect(db.inspectEncryptionKeyReferences("current", resume)).resolves.toEqual(full);
  } finally {
    await db.close();
  }
});

it("requires an explicit schema key even when the collection has no stored values", async () => {
  const storage = new MemoryStorageDriver();
  const current = Buffer.alloc(32, 2);
  let db = new DuraxisDatabase({
    storage,
    encryption: { keys: { current, old: Buffer.alloc(32, 1) }, activeKeyId: "current" },
  });
  try {
    await db.defineCollection({
      ...schema,
      fields: { id: { type: "string", primary: true }, ...schema.fields },
    });
    await expect(db.inspectEncryptionKeyReferences("old")).resolves.toEqual({
      defaultFields: 0,
      explicitFields: 0,
      schemaReferences: 1,
      isActiveKey: false,
      complete: true,
      continuation: null,
    });
    await db.close();

    db = new DuraxisDatabase({ storage, encryption: { keys: { current } } });
    await expect(db.inspectEncryptionKeyReferences("old")).rejects.toThrow(
      "Missing field encryption key for readers.code",
    );
    expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
  } finally {
    await db.close();
  }
});

it("reports no active key on an unencrypted database", async () => {
  const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
  try {
    await expect(db.inspectEncryptionKeyReferences("old")).resolves.toEqual({
      defaultFields: 0,
      explicitFields: 0,
      schemaReferences: 0,
      isActiveKey: false,
      complete: true,
      continuation: null,
    });
  } finally {
    await db.close();
  }
});

it("counts each explicit declaration once across empty and populated collections", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    encryption: {
      keys: { old: Buffer.alloc(32, 1), current: Buffer.alloc(32, 2) },
      activeKeyId: "current",
    },
  });
  try {
    const id = { type: "string", primary: true } as const;
    const { code, notes } = schema.fields;
    await db.defineCollection({ name: "readers", fields: { id, code, notes }, indexes: [] });
    await db.defineCollection({ name: "staff", fields: { id, code, badge: code }, indexes: [] });
    const empty = {
      defaultFields: 0,
      explicitFields: 0,
      schemaReferences: 3,
      isActiveKey: false,
      complete: true,
      continuation: null,
    };
    await expect(db.inspectEncryptionKeyReferences("old")).resolves.toEqual(empty);
    await expect(db.inspectEncryptionKeyReferences("current")).resolves.toEqual({
      ...empty,
      schemaReferences: 0,
      isActiveKey: true,
    });
    await db.transaction(async (tx) => {
      await tx.insertDocument("readers", { id: "a", code: "first" });
      await tx.insertDocument("readers", { id: "b", code: "second" });
    });
    await expect(db.inspectEncryptionKeyReferences("old")).resolves.toEqual({
      ...empty,
      explicitFields: 2,
    });
  } finally {
    await db.close();
  }
});

it("reserves authentication scratch space for the stored key ID and payload before decrypting", () => {
  const longId = "historical-".repeat(512);
  const encryption = new FieldEncryption(
    { old: Buffer.alloc(32, 1), [longId]: Buffer.alloc(32, 2) },
    "library",
    "old",
  );
  const key = recordKey(schema.name, "a");
  const location = {
    namespace: encryption.namespace,
    collection: schema.name,
    recordKey: key,
    field: "notes",
  };
  const envelope = (id: string, size: number) =>
    encryption.encrypt(location, Buffer.from(JSON.stringify("x".repeat(size))), id);
  const inspect = (notes: ReturnType<typeof envelope>, limit: number) => {
    const scope = new ResourceScope({ workingBytes: limit });
    const memory = new FieldMemory(scope, 16);
    try {
      const count = countFieldKeyReferences(
        encryption,
        memory,
        schema,
        key,
        { notes },
        notes.keyId,
      );
      expect(count).toEqual({ defaultFields: 1, explicitFields: 0 });
      return scope.metrics().highWater.workingBytes ?? 0;
    } finally {
      memory.release();
      expect(scope.metrics().current.workingBytes ?? 0).toBe(0);
      scope.close();
    }
  };
  const decrypt = vi.spyOn(encryption, "decrypt");
  try {
    const baseline = inspect(envelope("old", 1), 1024 * 1024);
    const historical = envelope(longId, 1);
    const withId = inspect(historical, 1024 * 1024);
    expect(withId - baseline).toBeGreaterThanOrEqual(
      encryption.associatedDataBudget(location, longId) -
        encryption.associatedDataBudget(location, "old"),
    );
    const large = envelope(longId, 32768);
    const peak = inspect(large, 1024 * 1024);
    expect(peak).toBeGreaterThan(withId);
    for (const [value, required] of [
      [historical, withId],
      [large, peak],
    ] as const) {
      decrypt.mockClear();
      expect(() => inspect(value, required - 1)).toThrow(ResourceExhaustedError);
      expect(decrypt).not.toHaveBeenCalled();
      expect(inspect(value, required)).toBe(required);
      expect(decrypt).toHaveBeenCalledTimes(1);
    }
  } finally {
    decrypt.mockRestore();
    encryption.close();
  }
});

it("rejects an incomplete inspection and can inspect a later snapshot", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    encryption: { keys: { old: Buffer.alloc(32, 1) } },
  });
  try {
    await expect(db.inspectEncryptionKeyReferences("old")).resolves.toEqual({
      defaultFields: 0,
      explicitFields: 0,
      schemaReferences: 0,
      isActiveKey: true,
      complete: true,
      continuation: null,
    });
    await db.defineCollection({
      ...schema,
      fields: { id: { type: "string", primary: true }, ...schema.fields },
    });
    await db.transaction((tx) => tx.insertDocument("readers", { id: "a", notes: "before" }));
    await expect(
      db.inspectEncryptionKeyReferences("old", { maxWorkingBytes: 1 }),
    ).rejects.toMatchObject({
      name: "ResourceExhaustedError",
      resource: "workingBytes",
      limit: 1,
    });
    expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
    await expect(db.inspectEncryptionKeyReferences("old", { maxReads: 1 })).rejects.toMatchObject({
      name: "ResourceExhaustedError",
      resource: "traversalReads",
      limit: 1,
    });
    expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
    await expect(db.inspectEncryptionKeyReferences("old")).resolves.toEqual({
      defaultFields: 1,
      explicitFields: 0,
      schemaReferences: 1,
      isActiveKey: true,
      complete: true,
      continuation: null,
    });
  } finally {
    await db.close();
  }
});

function usage(db: DuraxisDatabase) {
  const {
    workingBytes = 0,
    pendingOperations = 0,
    snapshots = 0,
  } = db.getMetrics().resources.current;
  return { workingBytes, pendingOperations, snapshots };
}

for (const mode of ["full", "resumed", "resumed with a match", "resumed after progress"] as const)
  for (const failure of ["authentication", "read", "missing object"] as const)
    it(`rejects inspection on ${failure} failure (${mode})`, async () => {
      const afterProgress = mode === "resumed after progress";
      const keyId = mode === "resumed with a match" || afterProgress ? "current" : "old";
      const storage = new MemoryStorageDriver();
      const options = { storage, physicalStorage: { strategy: "classic" } } as const;
      const { objectPrefix } = createPhysicalStorage(options);
      const old = Buffer.alloc(32, 1);
      const open = (key: Buffer) =>
        new DuraxisDatabase({
          ...options,
          cursorEncryption: { activeKeyId: "scan", keys: { scan: Buffer.alloc(32, 3) } },
          encryption: { activeKeyId: "current", keys: { current: Buffer.alloc(32, 2), old: key } },
        });
      let db = open(old);
      const get = storage.get.bind(storage);
      const reads = vi.spyOn(storage, "get");
      try {
        await db.defineCollection({
          ...schema,
          fields: { id: { type: "string", primary: true }, ...schema.fields },
        });
        const targetId = afterProgress ? "c" : "b";
        await db.transaction(async (tx) => {
          await tx.insertDocument("readers", { id: "a", notes: "first" });
          if (afterProgress) await tx.insertDocument("readers", { id: "b", notes: "second" });
          await tx.insertDocument("readers", { id: targetId, notes: "last", code: "historical" });
        });
        const recordReads = () =>
          reads.mock.calls.filter(([key]) => key.startsWith(objectPrefix)).map(([key]) => key);
        const objectFor = async (id: string) => {
          reads.mockClear();
          await db.getDocument("readers", id);
          const keys = recordReads();
          expect(keys).toHaveLength(1);
          return keys[0]!;
        };
        const firstObject = await objectFor("a");
        const remaining = afterProgress ? [await objectFor("b")] : [];
        const target = await objectFor(targetId);
        remaining.push(target);
        const objects = [firstObject, ...remaining];
        expect(new Set(objects).size).toBe(objects.length);
        reads.mockClear();
        const full = await db.inspectEncryptionKeyReferences(keyId);
        expect(full).toMatchObject({
          complete: true,
          defaultFields: keyId === "current" ? objects.length : 0,
          explicitFields: keyId === "old" ? 1 : 0,
        });
        expect(recordReads()).toEqual(objects);
        if (failure === "authentication") {
          // Issue the cursor under the same configuration that will read the last record.
          await db.close();
          db = open(Buffer.alloc(32, 4));
        }
        let continuation: string | undefined;
        if (mode !== "full") {
          reads.mockClear();
          const first = await db.inspectEncryptionKeyReferences(keyId, { maxRecords: 1 });
          assert(!first.complete);
          expect(recordReads()).toEqual([firstObject]);
          expect(first.defaultFields).toBe(keyId === "current" ? 1 : 0);
          expect(first.explicitFields).toBe(0);
          continuation = first.continuation;
        }
        const inspect = () =>
          db.inspectEncryptionKeyReferences(keyId, continuation ? { continuation } : {});
        reads.mockClear();
        if (failure !== "authentication") {
          const error = new Error("Record read failed");
          reads.mockImplementation(async (...args) => {
            if (args[0] !== target) return get(...args);
            if (failure === "missing object") return null;
            throw error;
          });
          if (failure === "missing object")
            await expect(inspect()).rejects.toThrow(`Missing committed object: ${target}`);
          else await expect(inspect()).rejects.toBe(error);
          reads.mockImplementation(get);
        } else {
          await expect(inspect()).rejects.toThrow("Could not authenticate encrypted field: code");
        }
        const expectedReads = mode === "full" ? objects : remaining;
        expect(recordReads()).toEqual(expectedReads);
        expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
        if (failure !== "authentication") {
          reads.mockClear();
          await expect(inspect()).resolves.toEqual(full);
          expect(recordReads()).toEqual(expectedReads);
        } else {
          await db.close();
          db = open(old);
          if (continuation) await expect(inspect()).rejects.toThrow("does not match");
          reads.mockClear();
          await expect(db.inspectEncryptionKeyReferences(keyId)).resolves.toEqual(full);
          expect(recordReads()).toEqual(objects);
        }
        expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
      } finally {
        reads.mockRestore();
        await db.close();
      }
    });

function latch() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

class PausedStorage extends MemoryStorageDriver {
  readonly started = latch();
  readonly resume = latch();
  paused = false;
  signal?: AbortSignal;

  override async get(...args: Parameters<MemoryStorageDriver["get"]>) {
    if (this.paused && args[0].includes("/objects/")) {
      this.paused = false;
      this.signal = args[1]?.signal;
      this.started.release();
      // Keep the read pending even after the caller cancels it.
      await this.resume.wait;
    }
    return super.get(...args);
  }
}

async function withPausedInspection(
  run: (
    db: DuraxisDatabase,
    storage: PausedStorage,
    controller: AbortController,
    result: ReturnType<DuraxisDatabase["inspectEncryptionKeyReferences"]>,
  ) => Promise<void>,
) {
  const storage = new PausedStorage();
  const db = new DuraxisDatabase({ storage, encryption: { keys: { old: Buffer.alloc(32, 1) } } });
  const controller = new AbortController();
  let result: ReturnType<DuraxisDatabase["inspectEncryptionKeyReferences"]> | undefined;
  try {
    await db.defineCollection({
      ...schema,
      fields: { id: { type: "string", primary: true }, ...schema.fields },
    });
    await db.transaction((tx) => tx.insertDocument("readers", { id: "a", notes: "before" }));
    expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
    storage.paused = true;
    result = db.inspectEncryptionKeyReferences("old", { signal: controller.signal });
    await Promise.race([
      storage.started.wait,
      result.then(() => {
        throw new Error("Expected a pending object read");
      }),
    ]);
    expect(usage(db).snapshots).toBe(1);
    expect(usage(db).pendingOperations).toBeGreaterThan(0);
    expect(usage(db).workingBytes).toBeGreaterThan(0);
    await run(db, storage, controller, result);
    await expect
      .poll(() => usage(db))
      .toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
  } finally {
    storage.resume.release();
    if (result) await Promise.allSettled([result]);
    await db.close();
  }
}

it("keeps the original snapshot while a writer commits and a second inspection runs", async () => {
  await withPausedInspection(async (db, storage, _controller, first) => {
    await db.transaction((tx) => tx.updateDocument("readers", "a", { code: "added" }));
    await expect(db.inspectEncryptionKeyReferences("old")).resolves.toEqual({
      defaultFields: 1,
      explicitFields: 1,
      schemaReferences: 1,
      isActiveKey: true,
      complete: true,
      continuation: null,
    });
    expect(usage(db).snapshots).toBe(1);
    storage.resume.release();
    await expect(first).resolves.toEqual({
      defaultFields: 1,
      explicitFields: 0,
      schemaReferences: 1,
      isActiveKey: true,
      complete: true,
      continuation: null,
    });
  });
});

it("keeps pending read reservations until the driver settles after cancellation", async () => {
  await withPausedInspection(async (db, storage, controller, result) => {
    const reason = new Error("Stop inspecting");
    controller.abort(reason);
    await expect(result).rejects.toBe(reason);
    expect(storage.signal?.aborted).toBe(true);
    expect(usage(db).pendingOperations).toBeGreaterThan(0);
    expect(usage(db).workingBytes).toBeGreaterThan(0);
    storage.resume.release();
  });
});

it("does not acquire a snapshot for an already aborted inspection", async () => {
  const storage = new MemoryStorageDriver();
  const db = new DuraxisDatabase({ storage });
  const get = vi.spyOn(storage, "get");
  try {
    const reason = new Error("Cancelled before acquisition");
    await expect(
      db.inspectEncryptionKeyReferences("old", { signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
    expect(get).not.toHaveBeenCalled();
    expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
  } finally {
    get.mockRestore();
    await db.close();
  }
});

it("matches a full inspection after resuming across a batch with no matching values", async () => {
  const storage = new MemoryStorageDriver();
  const db = new DuraxisDatabase({
    storage,
    encryption: {
      keys: { old: Buffer.alloc(32, 1), current: Buffer.alloc(32, 2) },
      activeKeyId: "old",
    },
  });
  try {
    await db.defineCollection({
      ...schema,
      fields: {
        id: { type: "number", primary: true },
        ...schema.fields,
        other: { type: "string", encrypted: { mode: "randomized", keyId: "current" } },
      },
    });
    await db.transaction(async (tx) => {
      await tx.insertDocument("readers", { id: 1, notes: "a", code: "one" });
      await tx.insertDocument("readers", { id: 2, notes: "b" });
      await tx.insertDocument("readers", { id: 3, other: "c" });
      await tx.insertDocument("readers", { id: 4, other: "d" });
      await tx.insertDocument("readers", { id: 5, code: "five" });
    });

    const full = await db.inspectEncryptionKeyReferences("old");
    expect(full).toMatchObject({
      defaultFields: 2,
      explicitFields: 2,
      schemaReferences: 1,
      isActiveKey: true,
      complete: true,
      continuation: null,
    });

    const reads = vi.spyOn(storage, "get");
    const objects = () =>
      reads.mock.calls.filter(([key]) => key.includes("/objects/")).map(([key]) => key);
    const first = await db.inspectEncryptionKeyReferences("old", { maxRecords: 2 });
    expect(objects()).toHaveLength(2);
    const partial = {
      ...full,
      explicitFields: 1,
      complete: false,
      continuation: expect.stringMatching(/.+/),
    };
    expect(first).toEqual(partial);
    assert(!first.complete);

    const second = await db.inspectEncryptionKeyReferences("old", {
      maxRecords: 2,
      continuation: first.continuation,
    });
    expect(second).toEqual(partial);
    assert(!second.complete);
    expect(objects()).toHaveLength(4);

    const last = await db.inspectEncryptionKeyReferences("old", {
      maxRecords: 2,
      continuation: second.continuation,
    });
    expect(last).toEqual(full);
    expect(last.continuation).toBeNull();
    expect(objects()).toHaveLength(5);
    expect(new Set(objects()).size).toBe(5);
    reads.mockRestore();
  } finally {
    await db.close();
  }
});

it("charges long historical key IDs when preparing the first inspection continuation", async () => {
  const storage = new MemoryStorageDriver();
  const open = (historicalId: string) =>
    new DuraxisDatabase({
      storage,
      cursorEncryption: { activeKeyId: "scan", keys: { scan: Buffer.alloc(32, 3) } },
      encryption: {
        activeKeyId: "current",
        keys: { current: Buffer.alloc(32, 1), [historicalId]: Buffer.alloc(32, 2) },
      },
    });
  const limits = { maxObjectBytes: 4096, maxWorkingBytes: 128 * 1024 };
  const batch = { ...limits, maxRecords: 1 };
  let db = open("old");
  try {
    // Plain records isolate key configuration costs from field authentication.
    await db.defineCollection({
      name: "books",
      fields: { id: { type: "string", primary: true } },
      indexes: [],
    });
    await db.transaction(async (tx) => {
      await tx.insertDocument("books", { id: "a" });
      await tx.insertDocument("books", { id: "b" });
    });
    const full = await db.inspectEncryptionKeyReferences("current", limits);
    expect(full.complete).toBe(true);
    expect((await db.inspectEncryptionKeyReferences("current", batch)).complete).toBe(false);
    await db.close();

    // Reopen with a cold identity cache. Only the historical key ID changes.
    const longId = "x".repeat(160_000);
    db = open(longId);
    await expect(db.inspectEncryptionKeyReferences("current", limits)).resolves.toEqual(full);
    const exhausted = {
      name: "ResourceExhaustedError",
      resource: "workingBytes",
      limit: limits.maxWorkingBytes,
    };
    await expect(db.inspectEncryptionKeyReferences("current", batch)).rejects.toMatchObject(
      exhausted,
    );
    expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });

    // A failed reservation must not populate the cache.
    await expect(db.inspectEncryptionKeyReferences("current", batch)).rejects.toMatchObject(
      exhausted,
    );
    const maxWorkingBytes = 4 * 1024 * 1024;
    const first = await db.inspectEncryptionKeyReferences("current", { ...batch, maxWorkingBytes });
    assert(!first.complete);
    expect((await db.inspectEncryptionKeyReferences("current", batch)).complete).toBe(false);
    const resume = { ...limits, continuation: first.continuation };
    await expect(db.inspectEncryptionKeyReferences("current", resume)).resolves.toEqual(full);
    await db.close();

    db = open(longId);
    await expect(db.inspectEncryptionKeyReferences("current", resume)).rejects.toMatchObject(
      exhausted,
    );
    expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
    await expect(
      db.inspectEncryptionKeyReferences("current", { ...resume, maxWorkingBytes }),
    ).resolves.toEqual(full);
  } finally {
    await db.close();
  }
});

it("applies the traversal budget to continuation encoding independently of record reads", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    encryption: { keys: { old: Buffer.alloc(32, 1) } },
  });
  try {
    await db.defineCollection({
      name: "books",
      fields: { id: { type: "string", primary: true } },
      indexes: [],
    });
    await db.transaction(async (tx) => {
      await tx.insertDocument("books", { id: "a".repeat(256) });
      await tx.insertDocument("books", { id: "b" });
    });
    // Index reads fit in 16 KiB. Encoding the long scan boundary needs more.
    const limits = { maxObjectBytes: 4096, maxWorkingBytes: 16 * 1024 };
    const full = await db.inspectEncryptionKeyReferences("old", limits);
    expect(full.complete).toBe(true);
    const batch = { ...limits, maxRecords: 1 };
    const expectExhaustion = async () => {
      await expect(db.inspectEncryptionKeyReferences("old", batch)).rejects.toMatchObject({
        name: "ResourceExhaustedError",
        resource: "workingBytes",
        limit: limits.maxWorkingBytes,
      });
      expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
    };
    await expectExhaustion();
    const larger = { ...batch, maxWorkingBytes: 128 * 1024 };
    const first = await db.inspectEncryptionKeyReferences("old", larger);
    assert(!first.complete);
    // Repeat with a cached keyring identity to isolate the cursor cost.
    await expectExhaustion();
    await expect(
      db.inspectEncryptionKeyReferences("old", { ...larger, continuation: first.continuation }),
    ).resolves.toEqual(full);

    await db.transaction(async (tx) => {
      await tx.insertDocument("books", { id: "0" });
    });
    expect((await db.inspectEncryptionKeyReferences("old", batch)).complete).toBe(false);
  } finally {
    await db.close();
  }
});

it("charges temporary memory when encoding an inspection continuation", () => {
  const keys = { activeKeyId: "scan", keys: { scan: Buffer.alloc(32, 3) } };
  const encode = (after: string, limit: number) => {
    const scope = new ResourceScope({ workingBytes: limit });
    try {
      const position = { after, defaultFields: 1, explicitFields: 0 };
      const cursor = encodeInspectionCursor(position, () => "snapshot", keys, "books", scope);
      expect(cursor.length).toBeGreaterThan(0);
      return scope.metrics().highWater.workingBytes ?? 0;
    } finally {
      expect(scope.metrics().current.workingBytes ?? 0).toBe(0);
      scope.close();
    }
  };
  const after = "a".repeat(512);
  const peak = encode(after, 1024 * 1024);
  expect(() => encode(after, 1)).toThrow(ResourceExhaustedError);
  expect(peak).toBeGreaterThan(encode("a", 1024 * 1024));
  expect(encode(after, peak)).toBe(peak);
  expect(() => encode(after, peak - 1)).toThrow(ResourceExhaustedError);
  // Escaping expands the payload enough to exceed the cursor size limit after reservation.
  expect(() => encode("\u0000".repeat(2048), 1024 * 1024)).toThrow("cursor exceeds maximum size");
});

it("charges temporary cursor memory by size and releases it on success and failure", () => {
  const keys = { activeKeyId: "scan", keys: { scan: Buffer.alloc(32, 3) } };
  const decode = (after: string, limit: number, binding = "snapshot") => {
    const position = { after, defaultFields: 1, explicitFields: 0 };
    const setup = new ResourceScope({ workingBytes: 1024 * 1024 });
    const cursor = encodeInspectionCursor(position, () => "snapshot", keys, "books", setup);
    setup.close();
    const scope = new ResourceScope({ workingBytes: limit });
    try {
      expect(decodeInspectionCursor(cursor, () => binding, keys, "books", scope)).toEqual(position);
      return scope.metrics().highWater.workingBytes ?? 0;
    } finally {
      expect(scope.metrics().current.workingBytes ?? 0).toBe(0);
      scope.close();
    }
  };
  const after = "a".repeat(512);
  const peak = decode(after, 1024 * 1024);
  expect(peak).toBeGreaterThan(decode("a", 1024 * 1024));
  expect(decode(after, peak)).toBe(peak);
  expect(() => decode(after, peak - 1)).toThrow(ResourceExhaustedError);
  expect(() => decode(after, peak, "other")).toThrow("does not match");
});

it("charges inspection continuation decoding before comparing the requested key", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    encryption: { keys: { old: Buffer.alloc(32, 1), current: Buffer.alloc(32, 2) } },
  });
  try {
    await db.defineCollection({
      ...schema,
      fields: { id: { type: "string", primary: true }, ...schema.fields },
    });
    await db.transaction(async (tx) => {
      await tx.insertDocument("readers", { id: "a", notes: "one" });
      await tx.insertDocument("readers", { id: "b", notes: "two" });
    });
    const first = await db.inspectEncryptionKeyReferences("old", { maxRecords: 1 });
    assert(!first.complete);
    const { continuation } = first;

    // A different key stops the inspection before an index read can exhaust the budget.
    await expect(db.inspectEncryptionKeyReferences("current", { continuation })).rejects.toThrow(
      "does not match",
    );
    await expect(
      db.inspectEncryptionKeyReferences("current", { continuation, maxWorkingBytes: 1 }),
    ).rejects.toMatchObject({ name: "ResourceExhaustedError", resource: "workingBytes", limit: 1 });
    expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
    await expect(db.inspectEncryptionKeyReferences("old", { continuation })).resolves.toEqual(
      await db.inspectEncryptionKeyReferences("old"),
    );
  } finally {
    await db.close();
  }
});

it("resumes with stable cursor keys after reopening and rejects stale or unrelated progress", async () => {
  const options = {
    storage: new MemoryStorageDriver(),
    cursorEncryption: { activeKeyId: "scan", keys: { scan: Buffer.alloc(32, 3) } },
    encryption: { keys: { old: Buffer.alloc(32, 1), current: Buffer.alloc(32, 2) } },
  };
  let db = new DuraxisDatabase(options);
  try {
    await db.defineCollection({
      ...schema,
      fields: { id: { type: "string", primary: true }, ...schema.fields },
    });
    await db.transaction(async (tx) => {
      await tx.insertDocument("readers", { id: "a", notes: "one" });
      await tx.insertDocument("readers", { id: "b", code: "two" });
      await tx.insertDocument("readers", { id: "c", notes: "three" });
    });
    const full = await db.inspectEncryptionKeyReferences("old");
    const first = await db.inspectEncryptionKeyReferences("old", { maxRecords: 1 });
    assert(!first.complete);
    const resume = { continuation: first.continuation, maxRecords: 2 };
    const query = {
      collection: "readers",
      limit: 1,
      orderBy: [{ field: "$id", direction: "ASC" }],
    } as const;
    const page = await db.queryPage(query);
    assert(page.nextCursor);
    await expect(
      db.inspectEncryptionKeyReferences("old", { continuation: page.nextCursor }),
    ).rejects.toThrow("Unsupported cursor format");
    await expect(db.queryPage({ ...query, cursor: first.continuation })).rejects.toThrow(
      "Unsupported cursor format",
    );
    await db.close();
    db = new DuraxisDatabase(options);
    await expect(db.inspectEncryptionKeyReferences("old", resume)).resolves.toEqual(full);
    await expect(db.inspectEncryptionKeyReferences("old", resume)).resolves.toEqual(full);
    await expect(db.inspectEncryptionKeyReferences("current", resume)).rejects.toThrow(
      "does not match",
    );
    await expect(
      db.inspectEncryptionKeyReferences("old", { continuation: "invalid" }),
    ).rejects.toThrow();
    await db.transaction((tx) => tx.updateDocument("readers", "a", { notes: "changed" }));
    await expect(db.inspectEncryptionKeyReferences("old", resume)).rejects.toThrow(
      "does not match",
    );
    expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
  } finally {
    await db.close();
  }
});

it("advances through skipped entries and rejects invalid batch sizes", async () => {
  const db = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    encryption: { keys: { old: Buffer.alloc(32, 1) } },
  });
  try {
    for (const maxRecords of [0, -1, 1.5, 10001, NaN, Infinity])
      await expect(db.inspectEncryptionKeyReferences("old", { maxRecords })).rejects.toThrow(
        RangeError,
      );
    const id = { type: "string", primary: true } as const;
    await db.defineCollection({ name: "books", fields: { id }, indexes: [] });
    await db.defineCollection({ ...schema, fields: { id, ...schema.fields } });
    await db.transaction(async (tx) => {
      await tx.insertDocument("books", { id: "a" });
      await tx.insertDocument("readers", { id: "a", notes: "kept" });
    });
    const first = await db.inspectEncryptionKeyReferences("old", { maxRecords: 1 });
    assert(!first.complete);
    expect(first.defaultFields).toBe(0);
    await expect(
      db.inspectEncryptionKeyReferences("old", { continuation: first.continuation }),
    ).resolves.toEqual(await db.inspectEncryptionKeyReferences("old"));
  } finally {
    await db.close();
  }
});

it("inspects classic binary records immediately after reopening with a cold layout cache", async () => {
  const options = {
    storage: new MemoryStorageDriver(),
    physicalCodec: "binary",
    physicalStorage: { strategy: "classic" },
    encryption: { keys: { old: Buffer.alloc(32, 1) } },
  } as const;
  let db = new DuraxisDatabase(options);
  try {
    await db.defineCollection({
      name: "readers",
      fields: { id: { type: "string", primary: true }, notes: schema.fields.notes },
      indexes: [],
    });
    await db.transaction((tx) => tx.insertDocument("readers", { id: "a", notes: "one" }));
    const before = await db.inspectEncryptionKeyReferences("old");
    expect(before).toMatchObject({ complete: true, defaultFields: 1 });
    await db.close();

    // Inspect before any other operation can populate the new instance's layout cache.
    db = new DuraxisDatabase({ ...options, resources: { maxPendingOperations: 2 } });
    await expect(db.inspectEncryptionKeyReferences("old")).resolves.toEqual(before);
    await db.close();

    // Keep storage reads small enough to isolate the layout's own working memory.
    db = new DuraxisDatabase(options);
    const limits = { maxObjectBytes: 64 * 1024, maxWorkingBytes: 1024 * 1024 };
    await expect(db.inspectEncryptionKeyReferences("old", limits)).rejects.toMatchObject({
      name: "ResourceExhaustedError",
      resource: "workingBytes",
      limit: limits.maxWorkingBytes,
    });
    expect(usage(db)).toEqual({ snapshots: 0, pendingOperations: 0, workingBytes: 0 });
    await expect(db.inspectEncryptionKeyReferences("old")).resolves.toEqual(before);
  } finally {
    await db.close();
  }
});

for (const physicalCodec of ["json", "binary", "segmented"] as const)
  for (const strategy of ["classic", "adaptive"] as const)
    it(`inspects current field references with ${strategy} + ${physicalCodec}`, async () => {
      const keys = { old: Buffer.alloc(32, 1), current: Buffer.alloc(32, 2) };
      const options = {
        storage: new MemoryStorageDriver(),
        physicalCodec,
        ...(strategy === "adaptive" ? { physicalStorage: { strategy } } : {}),
      };
      let db = new DuraxisDatabase({ ...options, encryption: { keys, activeKeyId: "old" } });
      try {
        const id = { type: "string", primary: true } as const;
        await db.defineCollection({ ...schema, fields: { id, ...schema.fields } });
        await db.defineCollection({
          name: "books",
          fields: { id, title: { type: "string" } },
          indexes: [],
        });
        await db.transaction(async (tx) => {
          await tx.insertDocument("books", { id: "a", title: "Book" });
          await tx.insertDocument("readers", { id: "a", notes: "before", code: "one" });
          await tx.insertDocument("readers", { id: "b", notes: "kept" });
        });
        await db.close();
        db = new DuraxisDatabase({ ...options, encryption: { keys, activeKeyId: "current" } });
        await db.transaction((tx) => tx.updateDocument("readers", "a", { notes: "after" }));
        await expect(db.inspectEncryptionKeyReferences("old")).resolves.toEqual({
          defaultFields: 1,
          explicitFields: 1,
          schemaReferences: 1,
          isActiveKey: false,
          complete: true,
          continuation: null,
        });
        await expect(db.inspectEncryptionKeyReferences("current")).resolves.toEqual({
          defaultFields: 1,
          explicitFields: 0,
          schemaReferences: 0,
          isActiveKey: true,
          complete: true,
          continuation: null,
        });
      } finally {
        await db.close();
      }
    });
