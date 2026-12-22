import { expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  DuraxisDatabase,
  QueryExecutor,
  ReferenceQueryExecutor,
  TransactionConcurrency,
  type QueryOperator,
  type QueryRow,
  type SortSpillStore,
} from "../../index.js";

const collection = "readers";
const notes = { collection, decrypt: ["notes"] };
const address = { collection, decrypt: ["address"] };

function open(storage: MemoryStorageDriver, addressKey = 2) {
  return new DuraxisDatabase({
    storage,
    encryption: { keys: { personal: Buffer.alloc(32, 1), contact: Buffer.alloc(32, addressKey) } },
  });
}

async function seed(storage = new MemoryStorageDriver()) {
  const db = open(storage);
  await db.defineCollection({
    name: collection,
    fields: {
      id: { type: "string", primary: true },
      name: { type: "string" },
      notes: { type: "string", encrypted: { mode: "randomized", keyId: "personal" } },
      address: { type: "string", encrypted: { mode: "randomized", keyId: "contact" } },
    },
    indexes: [],
  });
  await db.transaction(async (tx) => {
    for (const id of ["a", "b", "c"])
      await tx.insertDocument(collection, {
        id,
        name: id,
        notes: "note-" + id,
        address: "street-" + id,
      });
  });
  return db;
}

function gate() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ready, release };
}

it("isolates overlapping field selections and public reads on one context", async ({
  onTestFinished,
}) => {
  const db = await seed();
  onTestFinished(() => db.close());
  await db.transaction(async (tx) => {
    const context = tx.createQueryContext();
    const executor = new QueryExecutor();
    const resume = gate();
    const paused = (query: typeof notes) => {
      const entered = gate();
      const source: QueryOperator = {
        name: "paused scan",
        async *execute(current) {
          entered.release();
          await resume.ready;
          yield* current.scanCollection(collection);
        },
      };
      const stream = executor.execute(context, query, source)[Symbol.asyncIterator]();
      return { stream, entered: entered.ready, first: stream.next() };
    };
    const left = paused(notes);
    const right = paused(address);
    try {
      await Promise.all([left.entered, right.entered]);
      expect(await context.getDocument(collection, "a")).toStrictEqual({ name: "a" });
      resume.release();
      const [a, b] = await Promise.all([left.first, right.first]);
      expect(a.value.document).toStrictEqual({ name: "a", notes: "note-a" });
      expect(b.value.document).toStrictEqual({ name: "a", address: "street-a" });
      await left.stream.return?.();
      expect((await right.stream.next()).value.document).toStrictEqual({
        name: "b",
        address: "street-b",
      });
      expect(await context.getDocument(collection, "b")).toStrictEqual({ name: "b" });
    } finally {
      resume.release();
      await Promise.all([left.stream.return?.(), right.stream.return?.()]);
      context.close();
    }
  });
});

it("cancels one stream without closing a concurrent reader", async ({ onTestFinished }) => {
  const db = await seed();
  onTestFinished(() => db.close());
  const controller = new AbortController();
  const left = db.query(notes, { signal: controller.signal })[Symbol.asyncIterator]();
  const right = db.query(address)[Symbol.asyncIterator]();
  const [a, b] = await Promise.all([left.next(), right.next()]);
  expect(a.value.document).toStrictEqual({ name: "a", notes: "note-a" });
  expect(b.value.document).toStrictEqual({ name: "a", address: "street-a" });
  controller.abort(new Error("stop notes"));
  await expect(left.next()).rejects.toThrow("stop notes");
  expect((await right.next()).value.document).toStrictEqual({ name: "b", address: "street-b" });
  await right.return?.();
  await expect.poll(() => db.getMetrics().resources.current.workingBytes).toBe(0);
  expect(await db.getDocument(collection, "a")).toStrictEqual({ name: "a" });
});

it("keeps a valid stream usable after another field fails authentication", async ({
  onTestFinished,
}) => {
  const storage = new MemoryStorageDriver();
  const writer = await seed(storage);
  await writer.close();
  const db = open(storage, 3);
  onTestFinished(() => db.close());
  const stream = db.query(notes)[Symbol.asyncIterator]();
  expect((await stream.next()).value.document).toStrictEqual({ name: "a", notes: "note-a" });
  await expect(db.queryAll(address)).rejects.toThrow(/authenticate/);
  expect((await stream.next()).value.document).toStrictEqual({ name: "b", notes: "note-b" });
  await stream.return?.();
  expect(await db.getDocument(collection, "b")).toStrictEqual({ name: "b" });
  await db.transaction(async (tx) => {
    const context = tx.createQueryContext();
    const executor = new ReferenceQueryExecutor();
    try {
      await expect(executor.page(context, address)).rejects.toThrow(/authenticate/);
      expect(await context.getDocument(collection, "a")).toStrictEqual({ name: "a" });
      expect((await executor.page(context, notes)).rows[0]!.document).toStrictEqual({
        name: "a",
        notes: "note-a",
      });
    } finally {
      context.close();
    }
  });
  expect(db.getMetrics().resources.current.workingBytes).toBe(0);
});

it("rolls back one encrypted write without undoing another key's concurrent commit", async ({
  onTestFinished,
}) => {
  const db = await seed();
  onTestFinished(() => db.close());
  const staged = gate();
  const rollback = gate();
  const writer = db.transaction(async (tx) => {
    await tx.updateDocument(collection, "a", { notes: "discard" });
    staged.release();
    await rollback.ready;
    throw new Error("rollback notes");
  });
  try {
    await Promise.race([staged.ready, writer]);
    await db.transaction((tx) => tx.updateDocument(collection, "b", { address: "committed" }));
  } finally {
    rollback.release();
    await expect(writer).rejects.toThrow("rollback notes");
  }
  const rows = await db.queryAll({ collection, decrypt: true });
  expect(rows[0]!.document).toStrictEqual({ name: "a", notes: "note-a", address: "street-a" });
  expect(rows[1]!.document).toStrictEqual({ name: "b", notes: "note-b", address: "committed" });
  expect(db.getMetrics().resources.current.workingBytes).toBe(0);
});

it("isolates pending pessimistic writes from concurrent committed reads", async ({
  onTestFinished,
}) => {
  const db = await seed();
  onTestFinished(() => db.close());
  const staged = gate();
  const publish = gate();
  const writer = db.transaction(
    async (tx) => {
      await tx.updateDocument(collection, "a", { notes: "pending" });
      expect((await tx.queryPage({ ...notes, limit: 1 })).rows[0]!.document).toStrictEqual({
        name: "a",
        notes: "pending",
      });
      staged.release();
      await publish.ready;
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  try {
    await Promise.race([staged.ready, writer]);
    expect((await db.queryAll({ ...notes, limit: 1 }))[0]!.document).toStrictEqual({
      name: "a",
      notes: "note-a",
    });
  } finally {
    publish.release();
    await writer;
  }
  expect((await db.queryAll({ ...notes, limit: 1 }))[0]!.document).toStrictEqual({
    name: "a",
    notes: "pending",
  });
});

it("keeps plaintext out of sort runs and deletes them after early return", async ({
  onTestFinished,
}) => {
  const db = await seed();
  onTestFinished(() => db.close());
  const runs = new Map<string, QueryRow[]>();
  let writes = 0;
  const sortSpill: SortSpillStore = {
    async write(rows) {
      const run: QueryRow[] = [];
      for await (const row of rows) {
        expect(row.document.notes).toMatchObject({ keyId: "personal", version: 1 });
        expect(JSON.stringify(row.document)).not.toContain("note-" + row.id);
        expect(row.document).not.toHaveProperty("address");
        run.push(row);
      }
      const handle = String(++writes);
      runs.set(handle, run);
      return handle;
    },
    async *read(handle) {
      yield* runs.get(handle)!;
    },
    async delete(handle) {
      runs.delete(handle);
    },
  };
  for await (const row of db.query(
    { ...notes, orderBy: [{ field: "name", direction: "DESC" }] },
    { sortSpill, maxSortRowsInMemory: 2 },
  )) {
    expect(row.document).toStrictEqual({ name: "c", notes: "note-c" });
    break;
  }
  expect(writes).toBeGreaterThan(0);
  expect(runs.size).toBe(0);
  expect(db.getMetrics().resources.current.workingBytes).toBe(0);
});

it("drains a suspended encrypted stream and allows reopening the database", async () => {
  const storage = new MemoryStorageDriver();
  const db = await seed(storage);
  const stream = db.query(notes)[Symbol.asyncIterator]();
  try {
    expect((await stream.next()).value.document.notes).toBe("note-a");
    await db.close();
    expect(db.getMetrics().resources.current.workingBytes).toBe(0);
    expect((await stream.next()).done).toBe(true);
  } finally {
    await db.close();
  }
  const reopened = open(storage);
  try {
    expect((await reopened.queryAll(notes))[0]!.document.notes).toBe("note-a");
  } finally {
    await reopened.close();
  }
});
