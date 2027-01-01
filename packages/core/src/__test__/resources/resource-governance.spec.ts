import { OperationOwner } from "../../resources/operation-owner.js";
import { describe, expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase } from "../../database/duraxis-database.js";
import { QueryMemoryLimitError } from "../../query/executor/operators/operators.js";
import { ResourceScope, ResourceExhaustedError } from "../../resources/resource-manager.js";
import { createPhysicalStorage } from "../../physical/composition/physical-storage-factory.js";
import { JSONCodec } from "../../physical/codecs/json/json-codec.js";
import { SegmentedCodec } from "../../physical/codecs/segmented/segmented-codec.js";
import { BinaryCodec } from "../../physical/codecs/binary/binary-codec.js";
import { DEFAULT_RESOURCE_LIMITS } from "../../resources/resource-manager.js";
import { sha256 } from "../../integrity/integrity.js";
import { RecordLifecycle } from "../../physical/shared/records/record-lifecycle.js";

describe("hierarchical resource governance", () => {
  it("moves temporary preparation leases into the transaction scope before closure", () => {
    const transaction = new ResourceScope({ workingBytes: 1024 }),
      temporary = transaction.child({ workingBytes: 512 }),
      source = temporary.reserve({ workingBytes: 128 }),
      retained = source.transfer(transaction, { workingBytes: 256 });

    expect(temporary.metrics().current.workingBytes).toBe(0);
    expect(transaction.metrics().current.workingBytes).toBe(256);
    temporary.close();
    retained.resize({ workingBytes: 320 });
    expect(transaction.metrics().current.workingBytes).toBe(320);
    retained.release();
    expect(transaction.metrics().current.workingBytes).toBe(0);
    transaction.close();
  });

  it.for([
    ["classic", JSONCodec],
    ["classic", SegmentedCodec],
    ["classic", BinaryCodec],
    ["adaptive", JSONCodec],
    ["adaptive", SegmentedCodec],
    ["adaptive", BinaryCodec],
  ] as const)(
    "retains prepared and persisted record storage until ownership transfer (%s, %s)",
    async ([engine, Codec]) => {
      const storage = new MemoryStorageDriver(),
        scope = new ResourceScope({ workingBytes: 128 * 1024 * 1024 }),
        physical = createPhysicalStorage(
          engine === "adaptive"
            ? { storage, physicalStorage: { strategy: "adaptive" } }
            : { storage },
          scope,
          Codec,
        ).physical,
        schema = {
          name: "resource_records",
          fields: {
            id: { type: "number" as const, primary: true },
            value: { type: "string" as const },
          },
          indexes: [],
        },
        baseline = scope.metrics().current.workingBytes ?? 0,
        prepared = await physical.records.prepareDocument(
          { id: 1, value: "x".repeat(2000) },
          schema,
          undefined,
          DEFAULT_RESOURCE_LIMITS,
          scope,
        ),
        retained = physical.records.retainedBytes?.(prepared) ?? prepared.byteLength,
        plan = physical.records.planWrite(prepared, true);

      const currentWithRecord = scope.metrics().current.workingBytes ?? 0,
        layoutBytes = currentWithRecord - baseline - retained;
      expect(layoutBytes).toBeGreaterThanOrEqual(0);
      const beforePlanEncoding = scope.metrics().current.workingBytes ?? 0;
      expect(plan.workingBytes ?? 0).toBeGreaterThan(0);
      expect(scope.metrics().current.workingBytes ?? 0).toBe(beforePlanEncoding);
      const writeLease = scope.reserve({ workingBytes: plan.workingBytes ?? 0 });
      const persisted = plan.encode();
      expect(persisted.byteLength).toBeGreaterThan(0);
      expect(scope.metrics().current.workingBytes ?? 0).toBe(
        beforePlanEncoding + (plan.workingBytes ?? 0),
      );
      writeLease.release();
      expect(scope.metrics().current.workingBytes ?? 0).toBe(beforePlanEncoding);

      const stagedLease = physical.records.takePreparedReservation?.(prepared);
      expect(stagedLease).toBeDefined();
      if (!stagedLease) throw new Error("Prepared record lease was not available");
      stagedLease.release();
      physical.close?.();
      expect(scope.metrics().current.workingBytes ?? 0).toBe(0);
      scope.close();
    },
  );

  it.for([
    ["classic", "json"],
    ["classic", "segmented"],
    ["classic", "binary"],
    ["adaptive", "json"],
    ["adaptive", "segmented"],
    ["adaptive", "binary"],
  ] as const)(
    "transfers record reservations through staging, replacement, commit and rollback (%s, %s)",
    async ([engine, physicalCodec]) => {
      const db = new DuraxisDatabase({
        storage: new MemoryStorageDriver(),
        physicalStorage: engine === "adaptive" ? { strategy: "adaptive" } : { strategy: "classic" },
        physicalCodec,
      });
      const schema = {
        name: "reservation_records",
        fields: {
          id: { type: "string" as const, primary: true },
          value: { type: "string" as const },
        },
        indexes: [],
      };
      await db.defineCollection(schema);
      await db.transaction(async (tx) => {
        await tx.upsertDocument(schema.name, { id: "a", value: "x".repeat(1000) });
        const first = tx.resources.metrics().current;
        expect(first.writes).toBeGreaterThan(0);
        expect(first.workingBytes).toBeGreaterThan(0);
        await tx.upsertDocument(schema.name, { id: "a", value: "y".repeat(3000) });
        const replacement = tx.resources.metrics().current;
        expect(replacement.writes).toBe(first.writes);
        expect(replacement.writeBytes).toBeGreaterThan(first.writeBytes ?? 0);
        expect(replacement.workingBytes).toBeGreaterThan(0);
      });
      expect((await db.getDocument(schema.name, "a"))?.value).toBe("y".repeat(3000));
      const baseline = db.getMetrics().resources.current.workingBytes ?? 0;
      expect(db.getMetrics().resources.current.workingBytes ?? 0).toBe(baseline);

      await expect(
        db.transaction(async (tx) => {
          await tx.upsertDocument(schema.name, { id: "b", value: "z".repeat(2000) });
          expect(tx.resources.metrics().current.workingBytes).toBeGreaterThan(0);
          throw new Error("rollback reservation regression");
        }),
      ).rejects.toThrow("rollback reservation regression");
      expect(await db.getDocument(schema.name, "b")).toBeNull();
      expect(db.getMetrics().resources.current.workingBytes ?? 0).toBe(baseline);
      await db.close();
      expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    },
  );

  it("reuses the cached encoded write after a publication CAS retry", async () => {
    let encodeCalls = 0,
      failNextConditionalWrite = false;
    class CountingCodec extends JSONCodec {
      public override readonly records = (() => {
        const base = new JSONCodec().records;
        return Object.freeze({
          ...base,
          encodeDetailed(...args: Parameters<typeof base.encodeDetailed>) {
            encodeCalls++;
            return base.encodeDetailed(...args);
          },
        });
      })();
    }
    const storage = new MemoryStorageDriver(),
      originalPut = storage.put.bind(storage);
    storage.put = async (key, data, options) => {
      if (failNextConditionalWrite && options.condition.type === "if-version") {
        failNextConditionalWrite = false;
        return { success: false, reason: "conflict" };
      }
      return originalPut(key, data, options);
    };
    const db = new DuraxisDatabase({ storage, physicalCodec: CountingCodec });
    await db.defineCollection({
      name: "retry_records",
      fields: { id: { type: "string", primary: true }, value: { type: "string" } },
      indexes: [],
    });
    encodeCalls = 0;
    failNextConditionalWrite = true;
    await db.transaction(async (tx) => {
      await tx.upsertDocument("retry_records", { id: "a", value: "once" });
    });
    expect(encodeCalls).toBe(1);
    expect((await db.getDocument("retry_records", "a"))?.value).toBe("once");
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    await db.close();
  });

  it("keeps the previous staged write and lease when a replacement is rejected", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      resources: { maxPendingWriteBytes: 1024 },
    });
    await db.defineCollection({
      name: "atomic_replacement",
      fields: { id: { type: "string", primary: true }, value: { type: "string" } },
      indexes: [],
    });
    await db.transaction(async (tx) => {
      await tx.upsertDocument("atomic_replacement", { id: "a", value: "old" });
      const before = tx.resources.metrics().current;
      await expect(
        tx.upsertDocument("atomic_replacement", { id: "a", value: "x".repeat(2048) }),
      ).rejects.toBeInstanceOf(ResourceExhaustedError);
      const after = tx.resources.metrics().current;
      expect(after.writes).toBe(before.writes);
      expect(after.writeBytes).toBe(before.writeBytes);
      expect(after.workingBytes).toBe(before.workingBytes);
    });
    expect((await db.getDocument("atomic_replacement", "a"))?.value).toBe("old");
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    await db.close();
  });

  it.for([
    { preparedPadding: 0, persistedPadding: 256, shared: false },
    { preparedPadding: 256, persistedPadding: 0, shared: false },
    { preparedPadding: 0, persistedPadding: 0, shared: true },
  ])("accounts distinct and shared prepared/finalized backing stores (%s)", async (shape) => {
    class FramedCodec extends JSONCodec {
      public override readonly id = `resource-framing-${shape.preparedPadding}-${shape.persistedPadding}-${shape.shared}`;
      public override readonly formatIdentity = this.id;
      public override readonly records = (() => {
        const base = new JSONCodec().records,
          identity = this.id;
        return Object.freeze({
          ...base,
          resourceBounds(logicalBytes: number) {
            return {
              retainedBytes: logicalBytes * 8 + 4096,
              preparationWorkingBytes: logicalBytes * 8 + 4096,
              finalizationWorkingBytes: logicalBytes * 8 + 4096,
              verificationWorkingBytes: logicalBytes * 8 + 4096,
              decodingWorkingBytes: logicalBytes * 8 + 4096,
            };
          },
          encodeDetailed(...args: Parameters<typeof base.encodeDetailed>) {
            const descriptor = base.encodeDetailed(...args),
              logical = descriptor.bytes,
              prepared = new Uint8Array(logical.byteLength + shape.preparedPadding);
            if (shape.preparedPadding) prepared.fill(0x20);
            prepared.set(logical, shape.preparedPadding);
            const persisted = shape.shared
              ? prepared.subarray(shape.preparedPadding, shape.preparedPadding + logical.byteLength)
              : new Uint8Array(logical.byteLength + shape.persistedPadding);
            if (!shape.shared) {
              if (shape.persistedPadding) persisted.fill(0x20);
              persisted.set(logical, shape.persistedPadding);
            }
            return {
              ...descriptor,
              bytes: prepared,
              persistedBytes: persisted,
              preparedSize: prepared.byteLength,
              serializedSize: persisted.byteLength,
              integrity: { algorithm: "sha-256" as const, digest: sha256(persisted) },
              representation: { kind: "self-describing" as const, formatIdentity: identity },
            };
          },
        });
      })();
    }
    const storage = new MemoryStorageDriver(),
      physical = createPhysicalStorage({ storage }, FramedCodec).physical,
      scope = new ResourceScope({ workingBytes: 4 * 1024 * 1024 }),
      schema = {
        name: "framed_records",
        fields: { id: { type: "number" as const, primary: true } },
        indexes: [],
      },
      baseline = scope.metrics().current.workingBytes ?? 0,
      prepared = await physical.records.prepareDocument(
        { id: 1 },
        schema,
        undefined,
        DEFAULT_RESOURCE_LIMITS,
        scope,
      );
    expect(scope.metrics().current.workingBytes).toBe(physical.records.retainedBytes?.(prepared));
    const reservation = physical.records.takePreparedReservation?.(prepared);
    if (!reservation) throw new Error("Prepared record lease was not available");
    reservation.release();
    expect(scope.metrics().current.workingBytes ?? 0).toBe(baseline);
    physical.close?.();
    expect(scope.metrics().current.workingBytes ?? 0).toBe(0);
    scope.close();
  });

  it("rejects custom codec preparation before encoding when declared bounds cannot be admitted", async () => {
    let encodeCalls = 0;
    class OversizedBoundCodec extends JSONCodec {
      public override readonly records = (() => {
        const base = new JSONCodec().records;
        return Object.freeze({
          ...base,
          resourceBounds() {
            return {
              retainedBytes: 1,
              preparationWorkingBytes: 100_000,
              finalizationWorkingBytes: 0,
              verificationWorkingBytes: 1,
              decodingWorkingBytes: 1,
            };
          },
          encodeDetailed(...args: Parameters<typeof base.encodeDetailed>) {
            encodeCalls++;
            return base.encodeDetailed(...args);
          },
        });
      })();
    }
    const physical = createPhysicalStorage({}, OversizedBoundCodec).physical,
      scope = new ResourceScope({ workingBytes: 4096 }),
      schema = { name: "bounded", fields: {}, indexes: [] };
    await expect(
      physical.records.prepareDocument(
        { value: "small" },
        schema,
        undefined,
        DEFAULT_RESOURCE_LIMITS,
        scope,
      ),
    ).rejects.toThrow(ResourceExhaustedError);
    expect(encodeCalls).toBe(0);
    expect(scope.metrics().current.workingBytes ?? 0).toBe(0);
    scope.close();
  });

  it("retains cached validation documents until materialization consumes them", () => {
    const codec = new JSONCodec(),
      lifecycle = new RecordLifecycle(codec),
      scope = new ResourceScope({ workingBytes: 1024 * 1024 }),
      document = { id: 1, value: "validated cache" },
      bytes = codec.records.encodeDetailed(document, {
        name: "validation_cache",
        fields: {},
        indexes: [],
      }).bytes,
      context = {
        schema: { name: "validation_cache", fields: {}, indexes: [] },
        authenticatedReference: "authenticated-reference",
        limits: {
          logicalDocumentBytes: 4096,
          persistedBytes: bytes.byteLength,
          structuralDepth: 8,
        },
      };
    lifecycle.bindVerifiedBytes(bytes, context.authenticatedReference);
    lifecycle.validate(bytes, context, scope);
    const retained = scope.metrics().current.workingBytes ?? 0;
    expect(retained).toBeGreaterThan(0);
    expect(
      lifecycle.takeValidatedDocument(bytes, {
        ...context,
        limits: { ...context.limits, structuralDepth: 9 },
      }),
    ).toBeUndefined();
    expect(scope.metrics().current.workingBytes ?? 0).toBe(retained);
    expect(lifecycle.takeValidatedDocument(bytes, context)).toEqual(document);
    expect(scope.metrics().current.workingBytes ?? 0).toBe(0);
    scope.close();
  });

  it("does not finalize a persisted record again after its authenticated reference is restored", async () => {
    let finalizeCalls = 0;
    class NonIdempotentFinalizerCodec extends JSONCodec {
      public override readonly records = (() => {
        const base = new JSONCodec().records;
        return Object.freeze({
          ...base,
          finalize(bytes: Uint8Array) {
            finalizeCalls++;
            const finalized = new Uint8Array(bytes.byteLength + 1);
            finalized.set(bytes);
            finalized[bytes.byteLength] = 0x21;
            return finalized;
          },
          encodeDetailed(...args: Parameters<typeof base.encodeDetailed>) {
            const prepared = base.encodeDetailed(...args),
              persisted = this.finalize(prepared.bytes);
            return {
              ...prepared,
              persistedBytes: persisted,
              serializedSize: persisted.byteLength,
              integrity: { algorithm: "sha-256" as const, digest: sha256(persisted) },
            };
          },
        });
      })();
    }
    const physical = createPhysicalStorage({}, NonIdempotentFinalizerCodec).physical,
      scope = new ResourceScope({ workingBytes: 1024 * 1024 }),
      schema = { name: "finalize_once", fields: { id: { type: "number" as const } }, indexes: [] },
      prepared = await physical.records.prepareDocument(
        { id: 1 },
        schema,
        undefined,
        DEFAULT_RESOURCE_LIMITS,
        scope,
      ),
      firstPlan = physical.records.planWrite(prepared, true),
      persisted = firstPlan.encode(),
      reference = firstPlan.reference(persisted);
    await physical.records.verifyReference(reference, persisted);
    const rereadPlan = physical.records.planWrite(persisted, true);
    expect(rereadPlan.encode()).toEqual(persisted);
    expect(finalizeCalls).toBe(1);
    physical.records.takePreparedReservation?.(prepared)?.release();
    physical.close?.();
    scope.close();
  });

  it("atomically resizes reservations, shares parent limits and releases idempotently", () => {
    const parent = new ResourceScope({ workingBytes: 10 });
    const a = parent.child({});
    const b = parent.child({});
    const lease = a.reserve({ workingBytes: 6 });
    expect(() => b.reserve({ workingBytes: 5 })).toThrow(ResourceExhaustedError);
    expect(parent.metrics().current.workingBytes).toBe(6);
    expect(() => lease.resize({ workingBytes: 11 })).toThrow(ResourceExhaustedError);
    expect(parent.metrics().current.workingBytes).toBe(6);
    lease.resize({ workingBytes: 2 });
    b.reserve({ workingBytes: 8 });
    a.close();
    lease.release();
    a.close();
    b.close();
    expect(parent.metrics().current.workingBytes).toBe(0);
    expect(parent.metrics().highWater.workingBytes).toBe(10);
  });
  it("preserves accounting against a seeded reference model", () => {
    const scope = new ResourceScope({ workingBytes: 1000 });
    const leases = Array.from({ length: 16 }, () => scope.reserve({}));
    const values = new Array<number>(16).fill(0);
    let seed = 0x5eed;
    for (let step = 0; step < 2000; step++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const index = seed % values.length;
      const next = (seed >>> 8) % 150;
      const total = values.reduce((a, b) => a + b, 0) - values[index]! + next;
      if (total > 1000)
        expect(() => leases[index]!.resize({ workingBytes: next })).toThrow(ResourceExhaustedError);
      else {
        leases[index]!.resize({ workingBytes: next });
        values[index] = next;
      }
      expect(scope.metrics().current.workingBytes ?? 0).toBe(values.reduce((a, b) => a + b, 0));
    }
    scope.close();
    for (const lease of leases) lease.release();
    expect(scope.metrics().current.workingBytes).toBe(0);
  });
  it("keeps cancelled uninterruptible storage work protected until it settles", async () => {
    const scope = new ResourceScope({ workingBytes: 1024 });
    const storage = new MemoryStorageDriver();
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    storage.get = async () => {
      entered();
      await gate;
      return null;
    };
    let disposed = 0;
    const owner = new OperationOwner(
      scope,
      storage,
      10000,
      () => {
        disposed++;
      },
      128,
    );
    const read = owner.storage.get("key");
    const rejected = expect(read).rejects.toThrow();
    await started;
    owner.cancel();
    expect(disposed).toBe(0);
    expect(owner.pendingOperations).toBe(1);
    expect(scope.metrics().current.pendingOperations).toBe(1);
    release();
    await rejected;
    expect(disposed).toBe(1);
    expect(scope.metrics().current.workingBytes).toBe(0);
    owner.finish();
    owner.cancel();
    expect(disposed).toBe(1);
  });
  it("accounts concurrent bounded reads without charging duplicate storage buffers", async () => {
    const scope = new ResourceScope({ workingBytes: 32 * 1024 * 1024 });
    const storage = new MemoryStorageDriver();
    const owner = new OperationOwner(scope, storage, 10_000, () => {}, 4 * 1024 * 1024);

    await Promise.all(
      Array.from({ length: 3 }, (_, index) => owner.storage.get(`missing-${index}`)),
    );

    expect(scope.metrics().highWater.workingBytes).toBe(12 * 1024 * 1024);
    expect(scope.metrics().current.workingBytes).toBe(0);
    owner.finish();
  });
  async function seedPageItems(db: DuraxisDatabase) {
    await db.transaction(async (tx) => {
      tx.defineCollection({
        name: "items",
        fields: {
          id: { type: "string", primary: true },
          value: { type: "string" },
          label: { type: "string" },
        },
        indexes: [],
      });
      await tx.insertDocument("items", { id: "a", value: "first" });
      await tx.insertDocument("items", { id: "b", value: "x".repeat(512), label: "small" });
      await tx.insertDocument("items", { id: "c", value: "last" });
    });
  }

  it("allows a sort at the row limit and rejects the first excess row without spill", async ({
    onTestFinished,
  }) => {
    const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    onTestFinished(() => db.close());
    await seedPageItems(db);
    const query = { collection: "items", orderBy: [{ field: "value", direction: "ASC" as const }] };
    const rows = await db.queryAll(query, { maxSortRowsInMemory: 3 });
    expect(rows.map((row) => row.id)).toEqual(["a", "c", "b"]);
    await expect(db.queryAll(query, { maxSortRowsInMemory: 2 })).rejects.toBeInstanceOf(
      QueryMemoryLimitError,
    );
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
  });

  it("skips sorting for a zero-limit page", async ({ onTestFinished }) => {
    const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
    onTestFinished(() => db.close());
    await seedPageItems(db);
    const page = await db.queryPage(
      { collection: "items", orderBy: [{ field: "value", direction: "ASC" }], limit: 0 },
      { maxSortRowsInMemory: 2 },
    );
    expect(page).toEqual({ rows: [], nextCursor: null });
    await expect(
      db.queryPage({ collection: "items", limit: 0, cursor: "invalid" }),
    ).rejects.toThrow("Invalid query cursor");
  });

  it("paginates pending writes at the row limit inside a transaction", async ({
    onTestFinished,
  }) => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      resources: { maxResultRows: 2 },
    });
    onTestFinished(() => db.close());
    await db.defineCollection({
      name: "items",
      fields: { id: { type: "string", primary: true } },
      indexes: [],
    });
    await db.transaction(async (tx) => {
      const query = { collection: "items", limit: 2 };
      expect(await tx.queryPage({ ...query, limit: 0 })).toEqual({ rows: [], nextCursor: null });
      for (const id of ["a", "b", "c"]) await tx.insertDocument("items", { id });
      const first = await tx.queryPage(query);
      expect(first.rows.map((row) => row.id)).toEqual(["a", "b"]);
      expect(first.nextCursor).toBeTypeOf("string");
      const last = await tx.queryPage({ ...query, cursor: first.nextCursor! });
      expect(last.rows.map((row) => row.id)).toEqual(["c"]);
      expect(last.nextCursor).toBeNull();
    });
  });

  it("budgets projected rows and resumes using the unselected sort field", async ({
    onTestFinished,
  }) => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      resources: { maxResultBytes: 256 },
    });
    onTestFinished(() => db.close());
    await seedPageItems(db);
    const query = {
      collection: "items",
      projection: ["label"],
      orderBy: [{ field: "value", direction: "DESC" as const }],
      limit: 1,
    };
    const first = await db.queryPage(query);
    expect(first.rows).toEqual([{ id: "b", document: { label: "small" } }]);
    expect(first.nextCursor).toBeTypeOf("string");
    const second = await db.queryPage({ ...query, cursor: first.nextCursor! });
    expect(second.rows.map((row) => row.id)).toEqual(["c"]);
    await expect(db.queryPage({ ...query, projection: ["value"] })).rejects.toMatchObject({
      resource: "resultBytes",
    });
  });

  it.for(["ASC", "DESC"] as const)(
    "excludes lookahead from the row budget in %s order",
    async (direction, { onTestFinished }) => {
      const db = new DuraxisDatabase({
        storage: new MemoryStorageDriver(),
        resources: { maxResultRows: 1 },
      });
      onTestFinished(() => db.close());
      await seedPageItems(db);
      const query = { collection: "items", orderBy: [{ field: "value", direction }], limit: 1 };
      const expected = direction === "ASC" ? ["a", "c", "b"] : ["b", "c", "a"];
      let cursor: string | undefined;
      for (const id of expected) {
        const page = await db.queryPage({ ...query, cursor });
        expect(page.rows.map((row) => row.id)).toEqual([id]);
        if (id === expected.at(-1)) expect(page.nextCursor).toBeNull();
        else expect(page.nextCursor).toBeTypeOf("string");
        cursor = page.nextCursor ?? undefined;
      }
      await expect(db.queryPage({ ...query, limit: 2 })).rejects.toMatchObject({
        resource: "resultRows",
      });
      await expect(db.queryPage({ collection: "items" })).rejects.toMatchObject({
        resource: "resultRows",
      });
      expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    },
  );

  it("enforces the cumulative byte budget across projected rows", async ({ onTestFinished }) => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      resources: { maxResultBytes: 256 },
    });
    onTestFinished(() => db.close());
    await seedPageItems(db);
    await db.transaction(async (tx) => {
      for (const id of ["a", "b"]) await tx.upsertDocument("items", { id, label: id.repeat(120) });
    });

    const query = { collection: "items", projection: ["label"], limit: 1 };
    const first = await db.queryPage(query);
    expect(first.rows[0]?.document.label).toBe("a".repeat(120));
    expect(first.nextCursor).toBeTypeOf("string");
    const second = await db.queryPage({ ...query, cursor: first.nextCursor! });
    expect(second.rows[0]?.document.label).toBe("b".repeat(120));
    await expect(db.queryPage({ ...query, limit: 2 })).rejects.toMatchObject({
      resource: "resultBytes",
    });
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
  });

  it("charges a large lookahead row only when its page is requested", async ({
    onTestFinished,
  }) => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      resources: { maxResultBytes: 256 },
    });
    onTestFinished(() => db.close());
    await seedPageItems(db);
    const query = { collection: "items", limit: 1 };
    const first = await db.queryPage(query);
    expect(first.rows.map((row) => row.id)).toEqual(["a"]);
    expect(first.nextCursor).toBeTypeOf("string");
    await expect(db.queryPage({ ...query, cursor: first.nextCursor! })).rejects.toMatchObject({
      resource: "resultBytes",
    });
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
  });
  it("bounds materialization while allowing streaming beyond the result budget", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      resources: { maxResultRows: 2 },
    });
    await db.transaction(async (tx) => {
      tx.defineCollection({
        fields: { id: { type: "string", primary: true } },
        allowAdditionalFields: true,
        name: "items",
        indexes: [],
      });
      for (let i = 0; i < 5; i++)
        await tx.upsertDocument("items", { ...{ value: i }, id: String(i) });
    });
    await expect(db.queryAll({ collection: "items" })).rejects.toThrow(ResourceExhaustedError);
    let rows = 0;
    for await (const row of db.query({ collection: "items" })) {
      expect(row).toHaveProperty("id");
      rows++;
    }
    expect(rows).toBe(5);
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    await db.close();
  });
  it("bounds serialized pending bytes and replacement count without losing earlier writes", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      resources: { maxPendingWrites: 1, maxPendingWriteBytes: 8 },
    });
    await db.transaction((tx) => {
      tx.put("one", new Uint8Array(8));
      tx.put("one", new Uint8Array(4));
      expect(() => tx.put("two", new Uint8Array(1))).toThrow(ResourceExhaustedError);
      expect(() => tx.put("one", new Uint8Array(9))).toThrow(ResourceExhaustedError);
    });
    expect(await db.snapshot((reader) => reader.get("one"))).toHaveLength(4);
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
  });
  it("rejects large documents and excessive object depth before staging", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      resources: { maxDocumentBytes: 128, maxDocumentDepth: 2 },
    });
    await db.defineCollection({
      fields: { id: { type: "string", primary: true } },
      allowAdditionalFields: true,
      name: "items",
      indexes: [],
    });
    await expect(
      db.transaction(
        async (tx) =>
          await tx.upsertDocument("items", { ...{ text: "x".repeat(1024) }, id: "large" }),
      ),
    ).rejects.toThrow(ResourceExhaustedError);
    await expect(
      db.transaction(
        async (tx) =>
          await tx.upsertDocument("items", { ...{ a: { b: { c: true } } }, id: "deep" }),
      ),
    ).rejects.toThrow(ResourceExhaustedError);
    expect(await db.scanCollection("items")).toEqual([]);
  });
  it("expires an abandoned query and a callback that never settles", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      resources: { maxSnapshotLifetimeMs: 100 },
    });
    await db.transaction(async (tx) => {
      tx.defineCollection({
        fields: { id: { type: "string", primary: true } },
        allowAdditionalFields: true,
        name: "items",
        indexes: [],
      });
      await tx.upsertDocument("items", { ...{}, id: "1" });
    });
    vi.useFakeTimers();
    const iterator = db.query({ collection: "items" })[Symbol.asyncIterator]();
    await iterator.next();
    await vi.advanceTimersByTimeAsync(101);
    expect(db.getMetrics().resources.current.snapshots).toBe(0);
    // This transaction's timer is installed under the fake clock.
    const pending = db.transaction(async () => {
      await new Promise(() => {});
    });
    const rejection = expect(pending).rejects.toThrow("expired");
    await vi.advanceTimersByTimeAsync(101);
    await rejection;
    vi.useRealTimers();
    await iterator.return?.();
    await db.close();
    expect(db.getMetrics().resources.current.snapshots).toBe(0);
  });
});
