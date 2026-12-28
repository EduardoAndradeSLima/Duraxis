import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase, recordKey } from "../../index.js";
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
    });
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
    });
    expect(usage(db).snapshots).toBe(1);
    storage.resume.release();
    await expect(first).resolves.toEqual({
      defaultFields: 1,
      explicitFields: 0,
      schemaReferences: 1,
      isActiveKey: true,
      complete: true,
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
        });
        await expect(db.inspectEncryptionKeyReferences("current")).resolves.toEqual({
          defaultFields: 1,
          explicitFields: 0,
          schemaReferences: 0,
          isActiveKey: true,
          complete: true,
        });
      } finally {
        await db.close();
      }
    });
