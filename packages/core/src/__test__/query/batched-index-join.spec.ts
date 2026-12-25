import { describe, it, expect, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { RecordLifecycle } from "../../physical/shared/records/record-lifecycle.js";
import {
  DuraxisDatabase,
  ReferenceQueryExecutor,
  RuleBasedPlanner,
  PlanCompiler,
  QueryExecutor,
  ResourceExhaustedError,
  TransactionConflictError,
  type LogicalQuery,
  type QueryPredicate,
} from "../../index.js";

async function fixture(storage = new MemoryStorageDriver()) {
  const db = new DuraxisDatabase({ storage });
  await db.defineCollection({
    name: "parents",
    fields: { id: { type: "number", primary: true }, group: { type: "number" } },
    indexes: [],
  });
  await db.defineCollection({
    name: "children",
    fields: {
      id: { type: "number", primary: true },
      parent: { type: "number", nullable: true },
      rank: { type: "number" },
      payload: { type: "string" },
      at: { type: "date" },
    },
    indexes: [
      {
        name: "parent_rank",
        unique: false,
        fields: [
          { field: "parent", order: "DESC" },
          { field: "rank", order: "ASC" },
        ],
      },
    ],
  });
  await db.transaction(async (tx) => {
    for (let id = 1; id <= 6; id++) await tx.upsertDocument("parents", { id, group: id % 2 });
    for (let id = 1; id <= 12; id++)
      await tx.upsertDocument("children", {
        id,
        parent: id % 4 === 0 ? null : id % 4,
        rank: id,
        at: new Date(Date.UTC(2026, 0, (id % 4) + 1)),
      });
  });
  return db;
}
const query: LogicalQuery = {
  collection: "parents",
  alias: "p",
  joins: [
    {
      type: "left",
      source: "p",
      alias: "c",
      collection: "children",
      keys: [{ source: "$id", target: "parent" }],
    },
  ],
};

describe("native batched index join", () => {
  it("keeps in-flight joined object reads protected until cancellation cleanup settles", async () => {
    const storage = new MemoryStorageDriver();
    const db = await fixture(storage);
    const get = storage.get.bind(storage);
    let entered!: () => void, release!: () => void;
    let block = true;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    storage.get = async (key, options) => {
      const object = await get(key, options);
      if (
        block &&
        key.includes("/objects/") &&
        object &&
        new TextDecoder().decode(object.data).includes('"parent":')
      ) {
        block = false;
        entered();
        await gate;
      }
      return object;
    };
    try {
      const controller = new AbortController();
      const reason = new Error("cancel join");
      const usage = () => {
        const { pendingOperations = 0, workingBytes = 0 } = db.getMetrics().resources.current;
        return { pendingOperations, workingBytes };
      };
      const baseline = usage();
      const reading = db.queryAll(query, { signal: controller.signal });
      const rejected = expect(reading).rejects.toBe(reason);
      await ready;
      const decode = vi.spyOn(RecordLifecycle.prototype, "decode");
      const cleanup = vi.spyOn(RecordLifecycle.prototype, "releaseValidation");
      try {
        controller.abort(reason);
        const pending = usage();
        expect(pending.pendingOperations).toBeGreaterThan(baseline.pendingOperations);
        expect(pending.workingBytes).toBeGreaterThan(baseline.workingBytes);
        release();
        await rejected;
        await expect.poll(usage).toEqual(baseline);
        expect(decode).not.toHaveBeenCalled();
        expect(cleanup).toHaveBeenCalled();
      } finally {
        decode.mockRestore();
        cleanup.mockRestore();
      }
      await db.close();
      expect(usage()).toEqual({ pendingOperations: 0, workingBytes: 0 });
    } finally {
      release?.();
      await db.close();
    }
  });
  it("retains conservative transaction dependency validation after joined reads", async () => {
    const db = await fixture();
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const reader = db.transaction(async (tx) => {
        for await (const _ of tx.query(query)) {
          /* observe predicate */
        }
        await tx.upsertDocument("parents", { id: 6, group: 9 });
        entered();
        await gate;
      });
      const rejected = expect(reader).rejects.toBeInstanceOf(TransactionConflictError);
      await ready;
      await db.transaction((tx) => tx.upsertDocument("children", { id: 99, parent: 6, rank: 1 }));
      release();
      await rejected;
    } finally {
      release?.();
      await db.close();
    }
  });
  it("bounds repeated-key caching and releases resources on exhaustion and early return", async () => {
    const storage = new MemoryStorageDriver();
    let db = await fixture(storage);
    try {
      const reads = async (cacheEntries: number) =>
        db.transaction(async (tx) => {
          const context = tx.createQueryContext();
          const repeated: LogicalQuery = {
            ...query,
            joinBatchSize: 1,
            joinCacheEntries: cacheEntries,
            joins: [{ ...query.joins![0]!, keys: [{ source: "group", target: "parent" }] }],
          };
          try {
            const source = new PlanCompiler().compile(
              new RuleBasedPlanner().plan(repeated, context.catalog),
              context.catalog,
            );
            for await (const _ of new QueryExecutor().execute(context, repeated, source)) {
              /* consume */
            }
            return context.metrics.primaryLookups;
          } finally {
            context.close();
          }
        });
      expect(await reads(256)).toBeLessThan(await reads(0));
      const iterator = db.query(query)[Symbol.asyncIterator]();
      await iterator.next();
      await iterator.return?.();
      expect(db.getMetrics().resources.current.workingBytes).toBe(0);
      expect(db.getMetrics().resources.current.snapshots).toBe(0);
      await db.transaction(async (tx) => {
        for (let id = 1; id <= 12; id++)
          await tx.upsertDocument("children", {
            id,
            parent: 1,
            rank: id,
            payload: "x".repeat(8192),
          });
      });
      await db.close();
      db = new DuraxisDatabase({
        storage,
        resources: {
          maxQueryWorkingBytes: 128 * 1024,
          maxStorageReadBytes: 16 * 1024,
          maxDocumentBytes: 16 * 1024,
        },
      });
      await expect(db.queryAll(query)).rejects.toBeInstanceOf(ResourceExhaustedError);
      expect(db.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
      expect(db.getMetrics().resources.current.queries ?? 0).toBe(0);
    } finally {
      await db.close();
    }
  });
  it("matches an independent nested-loop oracle across seeded composite and multi-stage plans", async () => {
    const db = await fixture();
    let seed = 0x5eed;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    try {
      await db.transaction(async (tx) => {
        for (let id = 20; id < 60; id++)
          await tx.upsertDocument("children", { id, parent: random() % 8, rank: random() % 6 });
      });
      for (let iteration = 0; iteration < 16; iteration++) {
        const composite = iteration % 3 === 0;
        const candidate: LogicalQuery = {
          ...query,
          joinBatchSize: 1 + (random() % 8),
          joins: [
            {
              ...query.joins![0]!,
              type: iteration % 2 ? "inner" : "left",
              keys: composite
                ? [
                    { source: "$id", target: "rank" },
                    { source: "group", target: "parent" },
                  ]
                : query.joins![0]!.keys,
            },
            {
              type: iteration % 4 ? "left" : "inner",
              source: "c",
              alias: "p2",
              collection: "parents",
              keys: [{ source: "parent", target: "$id" }],
            },
          ],
        };
        const optimized = await db.queryAll(candidate);
        const reference = await db.transaction(async (tx) => {
          const context = tx.createQueryContext();
          const rows = [];
          try {
            for await (const row of new ReferenceQueryExecutor().execute(context, candidate))
              rows.push(row);
          } finally {
            context.close();
          }
          return rows;
        });
        const canonical = (rows: typeof optimized) =>
          rows
            .map((row) =>
              JSON.stringify([row.id, row.bindings?.c?.id ?? null, row.bindings?.p2?.id ?? null]),
            )
            .sort();
        expect(canonical(optimized)).toEqual(canonical(reference));
      }
    } finally {
      await db.close();
    }
  });
  it("preserves duplicates, LEFT nulls, index prefixes, and batch boundaries", async () => {
    const db = await fixture();
    try {
      for (const batchSize of [1, 2, 64]) {
        const rows = await db.queryAll({ ...query, joinBatchSize: batchSize });
        expect(rows.length).toBe(12);
        expect(
          rows
            .filter((row) => row.id === 1)
            .map((row) => row.bindings?.c?.id)
            .sort(),
        ).toEqual([1, 5, 9]);
        expect(rows.find((row) => row.id === 6)?.bindings?.c).toBeNull();
      }
      const explain = await db.explain(query);
      expect(explain.plan.joins?.[0]).toMatchObject({
        strategy: "batched-index-join",
        index: "parent_rank",
        batchSize: 64,
      });
      expect(explain.selectedIndexes).toContain("children/parent_rank");
    } finally {
      await db.close();
    }
  });

  it("filters, sorts and paginates complete distinct root graphs", async () => {
    const db = await fixture();
    try {
      const roots = {
        ...query,
        resultMode: "roots" as const,
        limit: 2,
        orderBy: [{ field: "$id", direction: "ASC" as const }],
      };
      const first = await db.queryPage(roots);
      expect(first.rows.map((row) => row.id)).toEqual([1, 2]);
      expect(first.rows[0]?.matches).toHaveLength(3);
      const second = await db.queryPage({ ...roots, cursor: first.nextCursor! });
      expect(second.rows.map((row) => row.id)).toEqual([3, 4]);
      expect(second.rows[0]?.matches).toHaveLength(3);
      const filtered = await db.queryAll({
        ...query,
        resultMode: "roots",
        where: { type: "comparison", field: "c.rank", operator: "gt", value: 8 },
        orderBy: [{ field: "c.rank", direction: "DESC" }],
      });
      expect(filtered.map((row) => row.id)).toEqual([3, 2, 1]);
      const onFiltered = await db.queryAll({
        ...query,
        joins: [
          {
            ...query.joins![0]!,
            on: { type: "comparison", field: "rank", operator: "gt", value: 100 },
          },
        ],
      });
      expect(onFiltered).toHaveLength(6);
      expect(onFiltered.every((row) => row.bindings?.c === null)).toBe(true);
      const missing = await db.queryAll({
        ...query,
        where: { type: "isMissing", field: "c.payload" },
      });
      expect(missing).toHaveLength(9);
      const nulls = await db.queryAll({ ...query, where: { type: "isNull", field: "c.payload" } });
      expect(nulls.map((row) => row.id)).toEqual([4, 5, 6]);
      const dated = {
        ...roots,
        limit: 1,
        orderBy: [{ field: "c.at", direction: "DESC" as const }],
      };
      const firstDate = await db.queryPage(dated);
      expect(firstDate.rows[0]?.id).toBe(3);
      const nextDate = await db.queryPage({ ...dated, cursor: firstDate.nextCursor! });
      expect(nextDate.rows[0]?.id).toBe(2);
    } finally {
      await db.close();
    }
  });

  it("uses one snapshot and sees the transaction write overlay on both sides", async () => {
    const db = await fixture();
    try {
      await db.transaction(async (tx) => {
        await tx.upsertDocument("parents", { id: 7, group: 0 });
        await tx.upsertDocument("children", { id: 99, parent: 7, rank: 0 });
        const rows = [];
        for await (const row of tx.query({
          ...query,
          where: { type: "comparison", field: "$id", operator: "eq", value: 7 },
        }))
          rows.push(row);
        expect(rows.map((row) => row.bindings?.c?.id)).toEqual([99]);
      });
      const iterator = db.query({ ...query, joinBatchSize: 1 })[Symbol.asyncIterator]();
      await iterator.next();
      await db.transaction((tx) => tx.upsertDocument("children", { id: 100, parent: 6, rank: 0 }));
      const rest = [];
      for (let row = await iterator.next(); !row.done; row = await iterator.next())
        rest.push(row.value);
      expect(rest.find((row) => row.id === 6)?.bindings?.c).toBeNull();
    } finally {
      await db.close();
    }
  });

  it("rejects missing indexes, invalid aliases, locks and invalid batch sizes", async () => {
    const db = await fixture();
    try {
      await expect(
        db.queryAll({
          ...query,
          joins: [{ ...query.joins![0]!, keys: [{ source: "$id", target: "rank" }] }],
        }),
      ).rejects.toThrow("indexed target");
      await expect(db.explain({ ...query, joinBatchSize: 0 })).rejects.toThrow("batch size");
      const cyclic: { type: "and"; predicates: QueryPredicate[] } = { type: "and", predicates: [] };
      cyclic.predicates.push(cyclic);
      await expect(
        db.explain({ ...query, joins: [{ ...query.joins![0]!, type: "inner" }], where: cyclic }),
      ).rejects.toThrow("complexity");
      await expect(
        db.explain({ ...query, joins: [{ ...query.joins![0]!, alias: "p" }] }),
      ).rejects.toThrow("alias");
      await expect(db.explain({ ...query, lock: { mode: "pessimistic_write" } })).rejects.toThrow(
        "locking",
      );
      const controller = new AbortController();
      controller.abort();
      await expect(db.queryAll(query, { signal: controller.signal })).rejects.toThrow();
    } finally {
      await db.close();
    }
  });
});
