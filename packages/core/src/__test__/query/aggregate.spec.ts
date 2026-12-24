import { describe, it, expect } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase, type AggregateQuery } from "../../index.js";
import { aggregateKernel } from "../../query/aggregation/kernels.js";

export const schema = {
  name: "sales",
  fields: {
    id: { type: "string", primary: true },
    category: { type: "string", required: true },
    amount: { type: "number", nullable: true },
    note: { type: "string", nullable: true },
  },
  indexes: [{ name: "category", unique: false, fields: [{ field: "category", order: "ASC" }] }],
} as const;
export async function fixture() {
  const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
  await db.defineCollection(schema);
  return db;
}
const total: AggregateQuery = {
  collection: "sales",
  relational: {
    select: [
      { type: "aggregate", function: "count", field: "*", alias: "rows" },
      { type: "aggregate", function: "count", field: "amount", alias: "present" },
      { type: "aggregate", function: "countDistinct", field: "amount", alias: "different" },
      ...(["sum", "avg", "min", "max"] as const).map((fn) => ({
        type: "aggregate" as const,
        function: fn,
        field: "amount",
        alias: fn,
      })),
    ],
  },
};
describe("native relational aggregates", () => {
  it("executes global, grouped, HAVING, DISTINCT, ordering and limits through public APIs", async () => {
    const db = await fixture();
    try {
      expect(await db.aggregateAll(total)).toEqual([
        { rows: 0, present: 0, different: 0, sum: null, avg: null, min: null, max: null },
      ]);
      await db.transaction(async (tx) => {
        for (const [i, amount] of [1, 2, 2, null, undefined].entries())
          await tx.upsertDocument("sales", {
            id: String(i),
            category: i % 2 ? "b" : "a",
            ...(amount === undefined ? {} : { amount }),
          });
        expect(await tx.aggregateAll(total)).toEqual([
          { rows: 5, present: 3, different: 2, sum: 5, avg: 5 / 3, min: 1, max: 2 },
        ]);
      });
      const grouped: AggregateQuery = {
        collection: "sales",
        relational: {
          select: [
            { type: "field", field: "category", alias: "category" },
            { type: "aggregate", function: "count", field: "*", alias: "count" },
          ],
          groupBy: ["category"],
          having: { type: "comparison", field: "count", operator: "gte", value: 2 },
        },
        orderBy: [{ field: "count", direction: "DESC" }],
        limit: 1,
      };
      expect(await db.aggregateAll(grouped)).toEqual([{ category: "a", count: 3 }]);
      expect(
        await db.aggregateAll({
          collection: "sales",
          relational: {
            select: [{ type: "field", field: "amount", alias: "value" }],
            distinct: true,
          },
          orderBy: [{ field: "value", direction: "ASC" }],
        }),
      ).toEqual([{ value: null }, { value: 1 }, { value: 2 }]);
    } finally {
      await db.close();
    }
  });
  it("uses compensated sums, merges states and rejects overflow", () => {
    const kernel = aggregateKernel("sum");
    const a = kernel.initialize();
    const b = kernel.initialize();
    kernel.accumulate(a, 1e16);
    kernel.accumulate(a, 1);
    kernel.accumulate(b, -1e16);
    kernel.merge(a, b);
    expect(kernel.finalize(a)).toBe(1);
    const overflow = kernel.initialize();
    kernel.accumulate(overflow, Number.MAX_VALUE);
    expect(() => kernel.accumulate(overflow, Number.MAX_VALUE)).toThrow(/overflow/);
    const count = aggregateKernel("count");
    const c = count.initialize();
    c.count = Number.MAX_SAFE_INTEGER;
    expect(() => count.accumulate(c, true)).toThrow(/count/);
  });
  it("rejects invalid aliases, fields, grouping and unsupported combinations", async () => {
    const db = await fixture();
    try {
      await expect(db.queryPage(total)).rejects.toThrow(/cursor pages/);
      for (const query of [
        { ...total, cursor: "bad" },
        {
          ...total,
          relational: {
            select: [{ type: "aggregate", function: "sum", field: "category", alias: "sum" }],
          },
        },
        {
          ...total,
          relational: { select: [{ type: "field", field: "category", alias: "__proto__" }] },
        },
        { ...total, relational: { ...total.relational, groupBy: ["missing"] } },
      ])
        await expect(db.aggregateAll(query as AggregateQuery)).rejects.toThrow();
    } finally {
      await db.close();
    }
  });
});

it("proves primary-key and secondary covering aggregation avoids document retrieval, with transaction overlays", async () => {
  const db = await fixture();
  try {
    await db.transaction(async (tx) => {
      for (let i = 0; i < 20; i++)
        await tx.upsertDocument("sales", { id: String(i), category: i % 2 ? "b" : "a", amount: i });
    });
    const query: AggregateQuery = {
      collection: "sales",
      relational: {
        select: [
          { type: "field", field: "category", alias: "category" },
          { type: "aggregate", function: "count", field: "*", alias: "count" },
        ],
        groupBy: ["category"],
      },
    };
    const plan = await db.explain(query);
    expect(plan.indexOnly).toBe(true);
    expect(plan.aggregationStrategy).toBe("streaming");
    expect(plan.operators).toContain("index-only-scan");
    let documents = -1;
    expect(
      await db.aggregateAll(query, {
        onMetrics: (m) => {
          documents = m.documentsRetrieved;
          expect(m.aggregateInputRows).toBe(20);
        },
      }),
    ).toEqual([
      { category: "a", count: 10 },
      { category: "b", count: 10 },
    ]);
    expect(documents).toBe(0);
    await db.transaction(async (tx) => {
      await tx.upsertDocument("sales", { id: "0", category: "b", amount: 0 });
      await tx.deleteDocument("sales", "1");
      await tx.upsertDocument("sales", { id: "new", category: "c" });
      expect(await tx.aggregateAll(query)).toEqual([
        { category: "a", count: 9 },
        { category: "b", count: 10 },
        { category: "c", count: 1 },
      ]);
      expect(
        await tx.aggregateAll(
          {
            collection: "sales",
            relational: {
              select: [{ type: "aggregate", function: "count", field: "*", alias: "count" }],
            },
          },
          { onMetrics: (m) => expect(m.documentsRetrieved).toBe(0) },
        ),
      ).toEqual([{ count: 20 }]);
    });
    const min: AggregateQuery = {
      collection: "sales",
      relational: {
        select: [{ type: "aggregate", function: "min", field: "category", alias: "min" }],
      },
    };
    expect((await db.explain(min)).boundaryOptimization).toBe("min");
    expect(
      await db.aggregateAll(min, { onMetrics: (m) => expect(m.aggregateInputRows).toBe(1) }),
    ).toEqual([{ min: "a" }]);
  } finally {
    await db.close();
  }
});

it("aggregates joined relational rows, including LEFT null bindings and to-many multiplication", async () => {
  const db = await fixture();
  try {
    await db.defineCollection({
      name: "details",
      fields: {
        id: { type: "string", primary: true },
        sale: { type: "string", required: true },
        value: { type: "number", required: true },
      },
      indexes: [{ name: "sale", unique: false, fields: [{ field: "sale", order: "ASC" }] }],
    });
    await db.addIndex("details", {
      name: "sale_value",
      unique: false,
      fields: [
        { field: "sale", order: "ASC" },
        { field: "value", order: "DESC" },
      ],
    });
    await db.transaction(async (tx) => {
      await tx.upsertDocument("sales", { id: "a", category: "a" });
      await tx.upsertDocument("sales", { id: "b", category: "b" });
      for (let i = 0; i < 3; i++)
        await tx.upsertDocument("details", { id: String(i), sale: "a", value: i + 1 });
    });
    const query: AggregateQuery = {
      collection: "sales",
      alias: "s",
      joins: [
        {
          type: "left",
          source: "s",
          alias: "d",
          collection: "details",
          keys: [{ source: "$id", target: "sale" }],
        },
        {
          type: "left",
          source: "s",
          alias: "e",
          collection: "details",
          keys: [{ source: "$id", target: "sale" }],
        },
      ],
      relational: {
        select: [
          { type: "aggregate", function: "count", field: "*", alias: "rows" },
          { type: "aggregate", function: "count", field: "d.value", alias: "matched" },
          { type: "aggregate", function: "sum", field: "d.value", alias: "sum" },
        ],
      },
    };
    expect((await db.explain(query)).indexOnly).toBe(true);
    const groupedRoot: AggregateQuery = {
      ...query,
      relational: {
        select: [
          { type: "field", field: "s.category", alias: "category" },
          { type: "aggregate", function: "count", field: "*", alias: "count" },
        ],
        groupBy: ["s.category"],
      },
      orderBy: [{ field: "category", direction: "ASC" }],
    };
    expect((await db.explain(groupedRoot)).aggregationStrategy).toBe("streaming");
    expect(
      await db.aggregateAll(groupedRoot, {
        onMetrics: (m) => expect(m.documentsRetrieved).toBe(0),
      }),
    ).toEqual([
      { category: "a", count: 9 },
      { category: "b", count: 1 },
    ]);

    expect(
      await db.aggregateAll(query, { onMetrics: (m) => expect(m.documentsRetrieved).toBe(0) }),
    ).toEqual([{ rows: 10, matched: 9, sum: 18 }]);
    await db.transaction(async (tx) => {
      const context = tx.createQueryContext();
      try {
        const { ReferenceQueryExecutor } = await import("../../index.js");
        const rows = [];
        for await (const row of new ReferenceQueryExecutor().aggregate(context, query))
          rows.push(row);
        expect(rows).toEqual([{ rows: 10, matched: 9, sum: 18 }]);
      } finally {
        context.close();
      }
    });
    await expect(
      db.transaction(async (tx) => {
        await tx.upsertDocument("details", { id: "0", sale: "b", value: 1 });
        await tx.upsertDocument("details", { id: "1", sale: "a", value: 10 });
        expect(
          await tx.aggregateAll(query, { onMetrics: (m) => expect(m.documentsRetrieved).toBe(0) }),
        ).toEqual([{ rows: 5, matched: 5, sum: 27 }]);
        throw new Error("covered join rollback");
      }),
    ).rejects.toThrow("covered join rollback");
  } finally {
    await db.close();
  }
});

it("matches SQLite and a full-scan reference for randomized groups and Top-K", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE sales (category TEXT, amount REAL)");
  const insert = sqlite.prepare("INSERT INTO sales VALUES (?, ?)");
  const db = await fixture();
  try {
    let state = 42;
    const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0);
    await db.transaction(async (tx) => {
      for (let i = 0; i < 200; i++) {
        const category = String(next() % 19),
          amount = next() % 7 === 0 ? null : (next() % 101) - 50;
        insert.run(category, amount);
        await tx.upsertDocument("sales", { id: String(i), category, amount });
      }
    });
    const query: AggregateQuery = {
      collection: "sales",
      relational: {
        select: [
          { type: "field", field: "category", alias: "category" },
          ...total.relational.select,
        ],
        groupBy: ["category"],
      },
      orderBy: [
        { field: "sum", direction: "DESC" },
        { field: "category", direction: "ASC" },
      ],
      limit: 7,
    };
    const actual = await db.aggregateAll(query);
    const expected = sqlite
      .prepare(
        "SELECT category, COUNT(*) AS rows, COUNT(amount) AS present, COUNT(DISTINCT amount) AS different, SUM(amount) AS sum, AVG(amount) AS avg, MIN(amount) AS min, MAX(amount) AS max FROM sales GROUP BY category ORDER BY sum DESC, category ASC LIMIT 7",
      )
      .all();
    expect(actual).toEqual(expected);
    await db.transaction(async (tx) => {
      const context = tx.createQueryContext();
      try {
        const { ReferenceQueryExecutor } = await import("../../index.js");
        const reference = [];
        for await (const row of new ReferenceQueryExecutor().aggregate(context, query))
          reference.push(row);
        expect(actual).toEqual(reference);
      } finally {
        context.close();
      }
    });
  } finally {
    sqlite.close();
    await db.close();
  }
});

it("retains predicates for optional indexes and retrieves only late-materialization survivors", async () => {
  const db = await fixture();
  try {
    await db.addIndex("sales", {
      name: "optional",
      unique: false,
      fields: [{ field: "amount", order: "ASC" }],
    });
    await db.transaction(async (tx) => {
      for (let i = 0; i < 20; i++)
        await tx.upsertDocument("sales", {
          id: String(i),
          category: i < 10 ? "a" : "b",
          ...(i % 3 ? { amount: i } : {}),
        });
    });
    const query: AggregateQuery = {
      collection: "sales",
      where: { type: "comparison", field: "category", operator: "eq", value: "a" },
      relational: {
        select: [{ type: "aggregate", function: "sum", field: "amount", alias: "sum" }],
      },
    };
    expect(
      await db.aggregateAll(query, {
        onMetrics: (m) => {
          expect(m.documentsRetrieved).toBe(10);
          expect(m.lateMaterializationFetches).toBe(10);
        },
      }),
    ).toEqual([{ sum: 27 }]);
    expect(
      await db.aggregateAll({
        collection: "sales",
        relational: {
          select: [{ type: "aggregate", function: "count", field: "*", alias: "count" }],
        },
      }),
    ).toEqual([{ count: 20 }]);
  } finally {
    await db.close();
  }
});

it("preserves predicate dependencies and snapshot isolation for index-only aggregate reads", async () => {
  const storage = new MemoryStorageDriver();
  const first = new DuraxisDatabase({ storage }),
    second = new DuraxisDatabase({ storage });
  await first.defineCollection(schema);
  await first.transaction((tx) => tx.upsertDocument("sales", { id: "initial", category: "a" }));
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const query: AggregateQuery = {
    collection: "sales",
    relational: { select: [{ type: "aggregate", function: "count", field: "*", alias: "count" }] },
  };
  const pending = first.transaction(async (tx) => {
    expect(await tx.aggregateAll(query)).toEqual([{ count: 1 }]);
    entered();
    await gate;
    expect(await tx.aggregateAll(query)).toEqual([{ count: 1 }]);
    await tx.upsertDocument("sales", { id: "local", category: "local" });
  });
  const settled = pending.then(
    () => undefined,
    (error) => error,
  );
  try {
    await ready;
    await second.transaction((tx) => tx.upsertDocument("sales", { id: "external", category: "b" }));
    release();
    const { TransactionConflictError } = await import("../../index.js");
    expect(await settled).toBeInstanceOf(TransactionConflictError);
    expect(await first.getDocument("sales", "local")).toBeNull();
  } finally {
    release();
    await settled;
    await first.close();
    await second.close();
  }
});

it("releases reservations on exhaustion, cancellation, early return and transaction closure", async () => {
  const storage = new MemoryStorageDriver();
  const setup = new DuraxisDatabase({ storage });
  await setup.defineCollection(schema);
  await setup.transaction(async (tx) => {
    for (let i = 0; i < 100; i++)
      await tx.upsertDocument("sales", { id: String(i), category: `group-${i}` });
  });
  await setup.close();
  const db = new DuraxisDatabase({ storage });
  const query: AggregateQuery = {
    collection: "sales",
    relational: {
      select: [
        { type: "field", field: "$id", alias: "id" },
        { type: "aggregate", function: "count", field: "*", alias: "count" },
      ],
      groupBy: ["$id"],
    },
  };
  try {
    const { ResourceExhaustedError } = await import("../../index.js");
    await db.transaction(async (tx) => {
      const base = tx.createQueryContext();
      const { QueryContext, QueryExecutor, CollectionScan } = await import("../../index.js");
      const { StorageKeyManager } = await import("../../security/storage-key-manager.js");
      const limited = new QueryContext(storage, base.snapshot, new StorageKeyManager(), {
        resources: base.resources,
        limits: { ...db.resourceLimits, maxQueryWorkingBytes: 12000 },
      });
      try {
        await expect(
          (async () => {
            for await (const _ of new QueryExecutor().aggregate(
              limited,
              query,
              new CollectionScan("sales"),
            )) {
            }
          })(),
        ).rejects.toBeInstanceOf(ResourceExhaustedError);
      } finally {
        limited.close();
        base.close();
      }
    });
    expect(db.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
    const projected: AggregateQuery = {
      collection: "sales",
      relational: { select: [{ type: "field", field: "$id", alias: "id" }] },
    };
    const distinctProjection = {
      ...projected,
      relational: { ...projected.relational, distinct: true },
    };
    expect((await db.explain(distinctProjection)).distinctStrategy).toBe("streaming");
    expect((await db.explain(distinctProjection)).operators).toContain("streaming-distinct");
    expect((await db.aggregateAll(distinctProjection)).length).toBe(100);
    for await (const _ of db.aggregate(projected)) break;
    expect(db.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
    const abort = new AbortController();
    abort.abort(new Error("cancel aggregate"));
    await expect(db.aggregateAll(projected, { signal: abort.signal })).rejects.toThrow(
      "cancel aggregate",
    );
    expect(db.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
    await db.transaction(async (tx) => {
      const before = db.getMetrics().resources.current;
      let completions = 0;
      const prepared = tx
        .aggregate(projected, { onMetrics: () => completions++ })
        [Symbol.asyncIterator]();
      expect(db.getMetrics().resources.current.queries).toBe((before.queries ?? 0) + 1);
      await prepared.return?.();
      expect(db.getMetrics().resources.current).toEqual(before);
      expect(completions).toBe(1);
      await prepared.return?.();
      expect(completions).toBe(1);
    });
    let escaped!: AsyncIterable<import("../../index.js").RelationalRow>;
    await db.transaction(async (tx) => {
      escaped = tx.aggregate(projected);
    });
    await expect(
      (async () => {
        for await (const _ of escaped) {
        }
      })(),
    ).rejects.toThrow();
  } finally {
    await db.close();
  }
});

it("handles unique keys, mixed directions, null groups and transaction-local index creation", async () => {
  const db = await fixture();
  try {
    await db.addIndex("sales", {
      name: "unique_note",
      unique: true,
      fields: [{ field: "note", order: "DESC" }],
    });
    await db.addIndex("sales", {
      name: "category_amount",
      unique: false,
      fields: [
        { field: "category", order: "DESC" },
        { field: "amount", order: "ASC" },
      ],
    });
    await db.transaction(async (tx) => {
      await tx.upsertDocument("sales", { id: "a", category: "a", amount: 3, note: "first" });
      await tx.upsertDocument("sales", { id: "b", category: "a", amount: null, note: "second" });
      await tx.upsertDocument("sales", { id: "c", category: "b" });
    });
    const grouped: AggregateQuery = {
      collection: "sales",
      relational: {
        select: [
          { type: "field", field: "amount", alias: "amount" },
          { type: "aggregate", function: "count", field: "*", alias: "count" },
        ],
        groupBy: ["amount"],
      },
      orderBy: [{ field: "amount", direction: "ASC" }],
    };
    expect(await db.aggregateAll(grouped)).toEqual([
      { amount: null, count: 2 },
      { amount: 3, count: 1 },
    ]);
    expect(
      await db.aggregateAll(
        {
          collection: "sales",
          where: { type: "comparison", field: "note", operator: "eq", value: "first" },
          relational: {
            select: [{ type: "aggregate", function: "min", field: "note", alias: "min" }],
          },
        },
        { onMetrics: (m) => expect(m.documentsRetrieved).toBe(0) },
      ),
    ).toEqual([{ min: "first" }]);
    await db.transaction(async (tx) => {
      await tx.addIndex("sales", {
        name: "new_index",
        unique: false,
        fields: [{ field: "category", order: "ASC" }],
      });
      expect(
        await tx.aggregateAll({
          collection: "sales",
          where: { type: "comparison", field: "category", operator: "eq", value: "a" },
          relational: {
            select: [{ type: "aggregate", function: "count", field: "*", alias: "count" }],
          },
        }),
      ).toEqual([{ count: 2 }]);
    });
  } finally {
    await db.close();
  }
});

it("differentiates streaming index groups from reference hash groups across randomized inputs", async () => {
  const db = await fixture();
  try {
    let seed = 991;
    const expected = new Map<string, number>();
    await db.transaction(async (tx) => {
      for (let i = 0; i < 300; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const category = `c${seed % 37}`;
        expected.set(category, (expected.get(category) ?? 0) + 1);
        await tx.upsertDocument("sales", { id: String(i), category });
      }
    });
    const query: AggregateQuery = {
      collection: "sales",
      relational: {
        select: [
          { type: "field", field: "category", alias: "category" },
          { type: "aggregate", function: "count", field: "*", alias: "count" },
        ],
        groupBy: ["category"],
      },
      orderBy: [{ field: "count", direction: "DESC" }],
      limit: 7,
    };
    const actual = await db.aggregateAll(query, {
      onMetrics: (m) => expect(m.documentsRetrieved).toBe(0),
    });
    expect(actual).toEqual(
      [...expected]
        .sort(([a, ac], [b, bc]) => bc - ac || a.localeCompare(b))
        .slice(0, 7)
        .map(([category, count]) => ({ category, count })),
    );
    await db.transaction(async (tx) => {
      const context = tx.createQueryContext();
      try {
        const { ReferenceQueryExecutor } = await import("../../index.js");
        const reference = [];
        for await (const row of new ReferenceQueryExecutor().aggregate(context, query))
          reference.push(row);
        expect(actual).toEqual(reference);
      } finally {
        context.close();
      }
    });
  } finally {
    await db.close();
  }
});

it("optimizes descending boundaries with ranges, staged deletes and staged indexed updates", async () => {
  const db = await fixture();
  try {
    await db.addIndex("sales", {
      name: "amount_desc",
      unique: false,
      fields: [{ field: "amount", order: "DESC" }],
    });
    await db.transaction(async (tx) => {
      for (let i = 0; i < 20; i++)
        await tx.upsertDocument("sales", { id: String(i), category: "a", amount: i });
    });
    const query: AggregateQuery = {
      collection: "sales",
      where: { type: "comparison", field: "amount", operator: "gte", value: 3 },
      relational: {
        select: [{ type: "aggregate", function: "max", field: "amount", alias: "max" }],
      },
    };
    expect(
      await db.aggregateAll(query, {
        onMetrics: (m) => {
          expect(m.aggregateInputRows).toBe(1);
          expect(m.documentsRetrieved).toBe(0);
        },
      }),
    ).toEqual([{ max: 19 }]);
    await db.transaction(async (tx) => {
      await tx.deleteDocument("sales", "19");
      await tx.upsertDocument("sales", { id: "18", category: "a", amount: 1 });
      await tx.upsertDocument("sales", { id: "new", category: "a", amount: 30 });
      expect(await tx.aggregateAll(query)).toEqual([{ max: 30 }]);
      const ids: AggregateQuery = {
        collection: "sales",
        where: { type: "in", field: "$id", values: ["1", "2", "absent"] },
        relational: {
          select: [{ type: "aggregate", function: "count", field: "*", alias: "count" }],
        },
      };
      expect(
        await tx.aggregateAll(ids, { onMetrics: (m) => expect(m.documentsRetrieved).toBe(0) }),
      ).toEqual([{ count: 2 }]);
    });
  } finally {
    await db.close();
  }
});

it("validates externally supplied aggregate plans and covers secondary IN without fetching documents", async () => {
  const db = await fixture();
  try {
    await db.transaction(async (tx) => {
      for (let i = 0; i < 8; i++)
        await tx.upsertDocument("sales", { id: String(i), category: i % 2 ? "a" : "b", amount: i });
    });
    const query: AggregateQuery = {
      collection: "sales",
      where: { type: "in", field: "category", values: ["a", "b", "a"] },
      relational: {
        select: [{ type: "aggregate", function: "count", field: "*", alias: "count" }],
      },
    };
    expect(
      await db.aggregateAll(query, { onMetrics: (m) => expect(m.documentsRetrieved).toBe(0) }),
    ).toEqual([{ count: 8 }]);
    expect(
      await db.aggregateAll(
        {
          collection: "sales",
          relational: {
            select: [{ type: "aggregate", function: "max", field: "$id", alias: "max" }],
          },
        },
        {
          onMetrics: (m) => {
            expect(m.documentsRetrieved).toBe(0);
            expect(m.aggregateInputRows).toBe(1);
          },
        },
      ),
    ).toEqual([{ max: "7" }]);
    const explanation = await db.explain(query);
    const actual = [];
    for await (const row of db.executePlan(query, explanation.plan)) actual.push(row);
    expect(actual).toEqual([{ count: 8 }]);
    const forged = structuredClone(explanation.plan);
    const bad = {
      ...forged,
      access: { ...forged.access, type: "collection-scan" as const, indexOnly: true },
    };
    await expect(
      (async () => {
        for await (const _ of db.executePlan(query, bad)) {
        }
      })(),
    ).rejects.toThrow();
    const altered = {
      ...forged,
      relational: {
        ...query.relational,
        select: [
          { type: "aggregate" as const, function: "count" as const, field: "*", alias: "other" },
        ],
      },
    };
    await expect(
      (async () => {
        for await (const _ of db.executePlan(query, altered)) {
        }
      })(),
    ).rejects.toThrow(/incompatible/);
  } finally {
    await db.close();
  }
});

it("falls back for sparse join indexes and observes transaction-local target schema changes", async () => {
  const db = await fixture();
  try {
    await db.defineCollection({
      name: "children",
      fields: {
        id: { type: "string", primary: true },
        sale: { type: "string", required: true },
        mark: { type: "number", nullable: true },
      },
      indexes: [
        {
          name: "sparse",
          unique: false,
          fields: [
            { field: "sale", order: "ASC" },
            { field: "mark", order: "ASC" },
          ],
        },
      ],
    });
    await db.transaction(async (tx) => {
      await tx.upsertDocument("sales", { id: "a", category: "a" });
      await tx.upsertDocument("sales", { id: "b", category: "b" });
      await tx.upsertDocument("children", { id: "1", sale: "a", mark: 1 });
      await tx.upsertDocument("children", { id: "2", sale: "a" });
    });
    const query: AggregateQuery = {
      collection: "sales",
      alias: "s",
      joins: [
        {
          type: "left",
          source: "s",
          alias: "c",
          collection: "children",
          keys: [{ source: "$id", target: "sale" }],
        },
      ],
      relational: {
        select: [{ type: "aggregate", function: "count", field: "*", alias: "count" }],
      },
    };
    expect((await db.explain(query)).indexOnly).toBe(false);
    expect(await db.aggregateAll(query)).toEqual([{ count: 3 }]);
    await db.transaction(async (tx) => {
      await tx.addIndex("children", {
        name: "complete_sale",
        unique: false,
        fields: [{ field: "sale", order: "ASC" }],
      });
      await tx.upsertDocument("children", { id: "3", sale: "a" });
      expect(await tx.aggregateAll(query)).toEqual([{ count: 4 }]);
    });
    expect(
      await db.aggregateAll(query, { onMetrics: (m) => expect(m.documentsRetrieved).toBe(0) }),
    ).toEqual([{ count: 4 }]);
  } finally {
    await db.close();
  }
});

it("preserves original strings when a legacy UTF-8 index key cannot prove lossless decoding", async () => {
  const db = await fixture();
  try {
    const original = "\ud800";
    await db.transaction((tx) => tx.upsertDocument("sales", { id: "a", category: original }));
    expect(
      await db.aggregateAll(
        {
          collection: "sales",
          relational: { select: [{ type: "field", field: "category", alias: "category" }] },
        },
        { onMetrics: (m) => expect(m.documentsRetrieved).toBe(1) },
      ),
    ).toEqual([{ category: original }]);
  } finally {
    await db.close();
  }
});

it("uses covered join predicates before retrieving surviving target documents", async () => {
  const db = await fixture();
  try {
    await db.defineCollection({
      name: "facts",
      fields: {
        id: { type: "string", primary: true },
        sale: { type: "string", required: true },
        score: { type: "number", required: true },
        payload: { type: "number", required: true },
      },
      indexes: [
        {
          name: "sale_score",
          unique: false,
          fields: [
            { field: "sale", order: "ASC" },
            { field: "score", order: "ASC" },
          ],
        },
      ],
    });
    await db.transaction(async (tx) => {
      await tx.upsertDocument("sales", { id: "a", category: "a" });
      for (let i = 0; i < 10; i++)
        await tx.upsertDocument("facts", { id: String(i), sale: "a", score: i, payload: i * 10 });
    });
    const query: AggregateQuery = {
      collection: "sales",
      alias: "s",
      joins: [
        {
          type: "inner",
          source: "s",
          alias: "f",
          collection: "facts",
          keys: [{ source: "$id", target: "sale" }],
          on: { type: "comparison", field: "score", operator: "gte", value: 8 },
        },
      ],
      relational: {
        select: [
          { type: "aggregate", function: "count", field: "*", alias: "rows" },
          { type: "aggregate", function: "sum", field: "f.payload", alias: "sum" },
        ],
      },
    };
    expect((await db.explain(query)).lateMaterialization).toBe(true);
    expect(
      await db.aggregateAll(query, {
        onMetrics: (metrics) => {
          expect(metrics.documentsRetrieved).toBe(2);
          expect(metrics.lateMaterializationFetches).toBe(2);
        },
      }),
    ).toEqual([{ rows: 2, sum: 170 }]);
    await db.transaction(async (tx) => {
      const context = tx.createQueryContext();
      try {
        const { ReferenceQueryExecutor } = await import("../../index.js");
        const rows = [];
        for await (const row of new ReferenceQueryExecutor().aggregate(context, query))
          rows.push(row);
        expect(rows).toEqual([{ rows: 2, sum: 170 }]);
        expect(context.metrics.documentsRetrieved).toBe(11);
      } finally {
        context.close();
      }
    });
  } finally {
    await db.close();
  }
});

it("treats foreign values outside a primary-key domain as unmatched LEFT JOIN bindings", async () => {
  const db = await fixture();
  try {
    await db.defineCollection({
      name: "numeric_targets",
      fields: { id: { type: "number", primary: true } },
      indexes: [],
    });
    await db.transaction(async (tx) => {
      await tx.upsertDocument("numeric_targets", { id: 1 });
      for (const [i, amount] of [1, 0.5, Number.MAX_SAFE_INTEGER + 1, null, undefined].entries())
        await tx.upsertDocument("sales", {
          id: String(i),
          category: "a",
          ...(amount === undefined ? {} : { amount }),
        });
    });
    expect(
      await db.aggregateAll({
        collection: "sales",
        alias: "s",
        joins: [
          {
            type: "left",
            source: "s",
            alias: "t",
            collection: "numeric_targets",
            keys: [{ source: "amount", target: "$id" }],
          },
        ],
        relational: {
          select: [
            { type: "aggregate", function: "count", field: "*", alias: "rows" },
            { type: "aggregate", function: "count", field: "t.$id", alias: "matched" },
          ],
        },
      }),
    ).toEqual([{ rows: 5, matched: 1 }]);
  } finally {
    await db.close();
  }
});

it("aggregates fractional numbers, boolean extrema and date groups with scalar null semantics", async () => {
  const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
  try {
    await db.defineCollection({
      name: "observations",
      fields: {
        id: { type: "string", primary: true },
        flag: { type: "boolean", nullable: true },
        at: { type: "date", nullable: true },
        amount: { type: "number", nullable: true },
      },
      indexes: [
        { name: "flag", unique: false, fields: [{ field: "flag", order: "DESC" }] },
        { name: "at", unique: false, fields: [{ field: "at", order: "ASC" }] },
      ],
    });
    const early = new Date("2020-01-01T00:00:00.000Z");
    const late = new Date("2021-01-01T00:00:00.000Z");
    const grouped: AggregateQuery = {
      collection: "observations",
      relational: {
        select: [
          { type: "field", field: "flag", alias: "flag" },
          { type: "field", field: "at", alias: "at" },
          { type: "aggregate", function: "count", field: "*", alias: "count" },
        ],
        groupBy: ["flag", "at"],
      },
      orderBy: [
        { field: "flag", direction: "ASC" },
        { field: "at", direction: "DESC" },
      ],
    };
    expect(await db.aggregateAll(grouped)).toEqual([]);
    await db.transaction(async (tx) => {
      await tx.upsertDocument("observations", { id: "a", flag: false, at: early, amount: 1.25 });
      await tx.upsertDocument("observations", { id: "b", flag: true, at: late, amount: -0.5 });
      await tx.upsertDocument("observations", { id: "c", flag: false, at: early, amount: 0.125 });
      await tx.upsertDocument("observations", { id: "d", flag: null, at: null, amount: null });
      await tx.upsertDocument("observations", { id: "e" });
    });
    expect(await db.aggregateAll(grouped)).toEqual([
      { flag: null, at: null, count: 2 },
      { flag: false, at: early, count: 2 },
      { flag: true, at: late, count: 1 },
    ]);
    expect(
      await db.aggregateAll({
        collection: "observations",
        relational: {
          select: [
            { type: "aggregate", function: "sum", field: "amount", alias: "sum" },
            { type: "aggregate", function: "avg", field: "amount", alias: "avg" },
            { type: "aggregate", function: "min", field: "amount", alias: "min" },
            { type: "aggregate", function: "max", field: "amount", alias: "max" },
          ],
        },
      }),
    ).toEqual([{ sum: 0.875, avg: 0.875 / 3, min: -0.5, max: 1.25 }]);
    expect(
      await db.aggregateAll(
        {
          collection: "observations",
          relational: {
            select: [
              { type: "aggregate", function: "min", field: "flag", alias: "min" },
              { type: "aggregate", function: "max", field: "flag", alias: "max" },
              { type: "aggregate", function: "countDistinct", field: "flag", alias: "different" },
            ],
          },
        },
        { onMetrics: (m) => expect(m.documentsRetrieved).toBe(0) },
      ),
    ).toEqual([{ min: false, max: true, different: 2 }]);
    expect(
      await db.aggregateAll(
        {
          collection: "observations",
          relational: {
            select: [{ type: "aggregate", function: "min", field: "at", alias: "first" }],
            having: { type: "comparison", field: "first", operator: "gte", value: early },
          },
        },
        {
          onMetrics: (m) => {
            expect(m.documentsRetrieved).toBe(0);
            expect(m.aggregateInputRows).toBe(1);
          },
        },
      ),
    ).toEqual([{ first: early }]);
    const distinct: AggregateQuery = {
      collection: "observations",
      relational: { select: [{ type: "field", field: "flag", alias: "flag" }], distinct: true },
      orderBy: [{ field: "flag", direction: "ASC" }],
    };
    expect((await db.explain(distinct)).distinctStrategy).toBe("hash");
    expect(await db.aggregateAll(distinct)).toEqual([
      { flag: null },
      { flag: false },
      { flag: true },
    ]);
  } finally {
    await db.close();
  }
});
