import { OperationOwner } from "../resources/operation-owner.js";
import { describe, expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase } from "../database/duraxis-database.js";
import { ResourceScope, ResourceExhaustedError } from "../resources/resource-manager.js";

describe("hierarchical resource governance", () => {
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
