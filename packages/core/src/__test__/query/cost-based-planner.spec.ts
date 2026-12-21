import { describe, expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  DuraxisDatabase,
  ReferenceQueryExecutor,
  RuleBasedPlanner,
  PlanCompiler,
  ResourceExhaustedError,
  StatisticsCatalog,
  ResourceScope,
  resolveOptimizerOptions,
  STORAGE_COST_PROFILES,
  createDatabase,
  estimatePlanCost,
  type LogicalQuery,
  type QueryPredicate,
  type OptimizerOptions,
  type AggregateQuery,
} from "../../index.js";

const schema = {
  name: "items",
  allowAdditionalFields: false,
  fields: {
    id: { type: "string", primary: true },
    sku: { type: "string", required: true },
    active: { type: "boolean", required: true },
    category: { type: "string", required: true },
    score: { type: "number", nullable: true },
    payload: { type: "json", required: true },
  },
  indexes: [
    { name: "sku", unique: true, fields: [{ field: "sku", order: "ASC" }] },
    { name: "active", unique: false, fields: [{ field: "active", order: "ASC" }] },
    { name: "category", unique: false, fields: [{ field: "category", order: "ASC" }] },
    { name: "score", unique: false, fields: [{ field: "score", order: "DESC" }] },
    {
      name: "category_score",
      unique: false,
      fields: [
        { field: "category", order: "ASC" },
        { field: "score", order: "DESC" },
      ],
    },
  ],
} as const;
const skew: LogicalQuery = {
  collection: "items",
  projection: ["category"],
  where: {
    type: "and",
    predicates: [
      { type: "comparison", field: "active", operator: "eq", value: true },
      { type: "comparison", field: "category", operator: "eq", value: "rare" },
    ],
  },
  orderBy: [{ field: "id", direction: "ASC" }],
};
const grouped: AggregateQuery = {
  collection: "items",
  relational: {
    select: [
      { type: "field", field: "category", alias: "category" },
      { type: "aggregate", function: "count", field: "*", alias: "count" },
    ],
    groupBy: ["category"],
  },
  orderBy: [{ field: "category", direction: "ASC" }],
};

async function collect<T>(rows: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const row of rows) values.push(row);
  return values;
}

async function fixture(
  optimizer: OptimizerOptions = { strategy: "cost-based", storageProfile: "memory" },
  recordFormat: "json" | "segmented" = "json",
) {
  const storage = new MemoryStorageDriver();
  const db = new DuraxisDatabase({ storage, optimizer, recordFormat });
  await db.defineCollection(schema);
  await db.transaction(async (tx) => {
    for (let i = 0; i < 80; i++)
      await tx.upsertDocument("items", {
        id: String(i).padStart(3, "0"),
        sku: `sku-${i}`,
        active: i !== 0,
        category: i % 20 === 1 ? "rare" : "common",
        ...(i % 5 === 0 ? {} : { score: i % 7 === 0 ? null : i % 13 }),
        payload: { blob: "x".repeat(1024) },
      });
  });
  return { storage, db };
}

describe("storage-aware CBO rollout", () => {
  it("preserves default explain admission while the query iterator limit is occupied", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      resources: { maxConcurrentQueries: 1 },
    });
    let iterator: AsyncIterator<unknown> | undefined;
    try {
      await db.defineCollection(schema);
      await db.transaction((tx) =>
        tx.insertDocument("items", {
          id: "a",
          sku: "a",
          active: true,
          category: "rare",
          payload: {},
        }),
      );
      iterator = db.query({ collection: "items" })[Symbol.asyncIterator]();
      await iterator.next();
      expect((await db.explain(skew)).plan.access.type).toBe("secondary-index-range-scan");
    } finally {
      await iterator?.return?.();
      await db.close();
    }
  });
  it("retains large-field size observations without admitting payloads into bounded statistics", async () => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      optimizer: { strategy: "cost-based", maxStatisticsBytes: 16384 },
    });
    try {
      await db.defineCollection({
        name: "large",
        fields: { id: { type: "string", primary: true }, text: { type: "string", required: true } },
        indexes: [],
      });
      await db.transaction((tx) =>
        tx.upsertDocument("large", { id: "a", text: "x".repeat(100000) }),
      );
      const statistics = await db.analyze("large");
      expect(statistics.fields.find((f) => f.field === "text")).toMatchObject({
        averageBytes: 100002,
        valueCounts: [],
        distinctValuesExact: false,
      });
      await db.close();
      expect(db.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
    } finally {
      await db.close();
    }
  });
  it("costs early limits, blocking sorts, serial scans and duplicate union fetches", async () => {
    const { db } = await fixture();
    try {
      const statistics = await db.analyze("items");
      const catalog = new Map([[schema.name, schema]]);
      const planner = new RuleBasedPlanner();
      const cost = (query: LogicalQuery, concurrency = 8) =>
        estimatePlanCost(
          planner.plan(query, catalog),
          query,
          statistics,
          schema,
          { ...STORAGE_COST_PROFILES.s3, effectiveReadConcurrency: concurrency },
          "latency",
        );
      const all: LogicalQuery = { collection: "items" };
      expect(cost({ ...all, limit: 1 }).documentRetrievals).toBe(1);
      expect(cost({ ...all, limit: 0 }).storageRequests).toBe(0);
      expect(
        cost({ ...all, limit: 1, orderBy: [{ field: "id", direction: "ASC" }] }).documentRetrievals,
      ).toBe(80);
      expect(cost(all, 1).totalCost).toBe(cost(all, 8).totalCost);
      const union: LogicalQuery = {
        ...all,
        where: {
          type: "or",
          predicates: [
            { type: "comparison", field: "active", operator: "eq", value: true },
            { type: "comparison", field: "category", operator: "eq", value: "common" },
          ],
        },
      };
      expect(cost(union).documentRetrievals).toBeGreaterThan(statistics.recordCount);
    } finally {
      await db.close();
    }
  });
  it("propagates integrity failures without restarting execution or falling back", async () => {
    const { db, storage } = await fixture();
    try {
      await db.analyze("items");
      const original = storage.get.bind(storage);
      const corruptReads = new Map<string, number>();
      vi.spyOn(storage, "get").mockImplementation(async (key, options) => {
        const object = await original(key, options);
        if (!key.includes("/objects/") || !object) return object;
        corruptReads.set(key, (corruptReads.get(key) ?? 0) + 1);
        const data = new Uint8Array(object.data);
        data[0] ^= 1;
        return { ...object, data };
      });
      await expect(db.queryAll(skew)).rejects.toThrow();
      // Every corrupt object is fetched once; integrity failures never trigger a retry.
      expect(corruptReads.size).toBeGreaterThan(0);
      expect([...corruptReads.values()].every((count) => count === 1)).toBe(true);
    } finally {
      vi.restoreAllMocks();
      await db.close();
    }
  });
  it("uses statistics to prefer a selective index over the deterministic rule priority", async () => {
    const { db } = await fixture();
    try {
      expect((await db.explain(skew)).optimizer?.fallbackReason).toBe("statistics missing");
      const statistics = await db.analyze("items");
      expect(statistics.recordCount).toBe(80);
      expect(statistics.fields.find((f) => f.field === "score")?.missingFraction).toBe(0.2);
      const plan = await db.explain(skew);
      expect(plan.optimizer?.effectiveStrategy).toBe("cost-based");
      expect(plan.selectedIndexes).toEqual(["category"]);
      expect(plan.optimizer?.candidates[0]?.index).toBe("active");
      expect(plan.optimizer?.estimatedSavings).toBeGreaterThan(0);
      expect(plan.optimizer?.materialization).toBe("adaptive");
      expect(plan.optimizer?.materializationReason).toBe(
        "Physical encoding and field placement are unknown; ranking uses complete reads and execution adapts to each authenticated reference",
      );
      expect(await db.queryAll(skew)).toHaveLength(4);
      expect(
        (await db.queryAll(skew)).every((r) => Object.keys(r.document).join() === "category"),
      ).toBe(true);
    } finally {
      await db.close();
    }
  });

  it("keeps the Rule-Based default and exact baseline plans available", async () => {
    const { db } = await fixture({ strategy: "rule-based" });
    try {
      await db.analyze("items");
      const explanation = await db.explain(skew);
      expect(explanation.optimizer).toBeUndefined();
      expect(explanation.plan).toEqual(
        new RuleBasedPlanner().plan(skew, new Map([[schema.name, schema]])),
      );
    } finally {
      await db.close();
    }
  });

  it("runs shadow ranking while executing the unchanged baseline", async () => {
    const { db } = await fixture({ strategy: "shadow", storageProfile: "memory" });
    try {
      await db.analyze("items");
      const explanation = await db.explain(skew);
      expect(explanation.selectedIndexes).toEqual(["active"]);
      expect(explanation.optimizer?.effectiveStrategy).toBe("rule-based");
      expect(explanation.optimizer?.shadowCandidate).not.toBe("baseline");
      expect(await db.queryAll(skew)).toHaveLength(4);
    } finally {
      await db.close();
    }
  });

  it("plans deterministically with no storage reads inside a captured transaction", async () => {
    const { db, storage } = await fixture();
    try {
      await db.analyze("items");
      await db.transaction(async (tx) => {
        const before = storage.getMetrics();
        const first = await tx.explain(skew);
        const second = await tx.explain(skew);
        expect(second.plan).toEqual(first.plan);
        expect(storage.getMetrics()).toEqual(before);
        expect(first.optimizer?.effectiveStrategy).toBe("cost-based");
        expect(JSON.stringify(first.optimizer)).not.toContain("rare");
      });
    } finally {
      await db.close();
    }
  });

  it.each([
    { name: "candidate", options: { maxCandidates: 1 } },
    { name: "work", options: { maxPlanningWork: 1 } },
    { name: "memory", options: { maxPlanningBytes: 1 } },
  ])("falls back before execution for an exhausted $name budget", async ({ name, options }) => {
    const { db } = await fixture({ strategy: "cost-based", ...options });
    try {
      await db.analyze("items");
      expect((await db.explain(skew)).optimizer?.fallbackReason).toContain(name);
      expect(await db.queryAll(skew)).toHaveLength(4);
    } finally {
      await db.close();
    }
  });

  it("falls back for stale/incompatible statistics without suppressing invalid queries", async () => {
    const { db } = await fixture();
    try {
      const stats = await db.analyze("items");
      db.setQueryStatistics({ ...stats, schemaSignature: "incompatible" });
      expect((await db.explain(skew)).optimizer?.statistics).toBe("incompatible");
      db.setQueryStatistics({ ...stats, generation: "stale" });
      expect((await db.explain(skew)).optimizer?.fallbackReason).toContain("stale");
      await expect(db.explain({ collection: "unknown" })).rejects.toThrow("Unknown collection");
      await expect(db.explain({ collection: "items", projection: ["unknown"] })).rejects.toThrow(
        "Unknown query field",
      );
      expect(() => db.setQueryStatistics({ ...stats, averageRecordBytes: NaN })).toThrow(
        "Invalid query statistics",
      );
      expect(() => db.setQueryStatistics({ ...stats, recordCount: -1 })).toThrow(
        "Invalid query statistics",
      );
      db.setQueryStatistics(stats);
      await db.transaction((tx) =>
        tx.upsertDocument("items", {
          id: "new",
          sku: "new",
          active: true,
          category: "rare",
          payload: {},
        }),
      );
      expect((await db.explain(skew)).optimizer?.statistics).toBe("available");
      expect((await db.explain(skew)).optimizer?.statisticsConfidence).toBeLessThan(
        stats.confidence,
      );
      expect(await db.queryAll(skew)).toHaveLength(5);
    } finally {
      await db.close();
    }
  });

  it("never converts estimated zero cardinality into an empty physical scan", async () => {
    const { db } = await fixture();
    try {
      const stats = await db.analyze("items");
      db.setQueryStatistics({
        ...stats,
        recordCount: 0,
        sampleSize: 0,
        totalRecordBytes: 0,
        fields: [],
        indexes: [],
      });
      expect((await db.explain(skew)).plan.access.type).not.toBe("empty");
      expect(await db.queryAll(skew)).toHaveLength(4);
    } finally {
      await db.close();
    }
  });

  it("preserves pending replacements/deletes, schema overlays and transaction-local inserts", async () => {
    const { db } = await fixture();
    try {
      await db.analyze("items");
      await db.transaction(async (tx) => {
        await tx.deleteDocument("items", "001");
        await tx.upsertDocument("items", {
          id: "pending",
          sku: "pending",
          active: true,
          category: "rare",
          payload: {},
        });
        await tx.upsertDocument("items", { id: "021", category: "common" });
        expect((await tx.explain(skew)).optimizer?.effectiveStrategy).toBe("cost-based");
        const actual = await collect(tx.query(skew));
        const context = tx.createQueryContext();
        try {
          expect(actual).toEqual(
            await collect(new ReferenceQueryExecutor().execute(context, skew)),
          );
        } finally {
          context.close();
        }
      });
    } finally {
      await db.close();
    }
  });

  it("retains primary/unique fast paths and enforceable require-index policy", async () => {
    const { db } = await fixture();
    try {
      for (const field of ["$id", "sku"]) {
        const explanation = await db.explain({
          collection: "items",
          where: {
            type: "comparison",
            field,
            operator: "eq",
            value: field === "$id" ? "001" : "sku-1",
          },
        });
        expect(explanation.optimizer?.fallbackReason).toContain("fast path");
      }
      await db.analyze("items");
      const explanation = await db.explain({ ...skew, accessPolicy: "require-index" });
      expect(explanation.optimizer?.effectiveStrategy).toBe("cost-based");
      expect(explanation.plan.access.type).not.toBe("collection-scan");
      await expect(
        db.explain({ collection: "items", accessPolicy: "require-index" }),
      ).rejects.toThrow("Index required");
    } finally {
      await db.close();
    }
  });

  it("uses existing index-only aggregation and preserves supplied-plan validation", async () => {
    const { db } = await fixture();
    try {
      await db.analyze("items");
      const explanation = await db.explain(grouped);
      expect(explanation.optimizer?.materialization).toBe("index-only");
      expect(
        explanation.optimizer?.candidates.find(
          (c) => c.id === explanation.optimizer?.selectedCandidate,
        )?.cost?.documentRetrievals,
      ).toBe(0);
      const expected = await db.aggregateAll(grouped);
      expect(await collect(db.executePlan(grouped, explanation.plan))).toEqual(expected);
      await expect(
        collect(
          db.executePlan(grouped, {
            ...explanation.plan,
            access: {
              type: "empty",
              collection: "items",
              producedOrdering: [],
              deterministicOrdering: false,
            },
          }),
        ),
      ).rejects.toThrow("incompatible");
      await expect(
        collect(
          db.executePlan(grouped, {
            ...explanation.plan,
            residualPredicate: {
              type: "comparison",
              field: "category",
              operator: "eq",
              value: "rare",
            },
          }),
        ),
      ).rejects.toThrow("incompatible");
      const baseline = new RuleBasedPlanner().plan(grouped, new Map([[schema.name, schema]]));
      expect(await collect(db.executePlan(grouped, baseline))).toEqual(expected);
    } finally {
      await db.close();
    }
  });

  it("bounds administrative work, honors cancellation and installs no partial statistics", async () => {
    const { db } = await fixture();
    try {
      await expect(db.analyze("items", { maxRecords: 1 })).rejects.toBeInstanceOf(
        ResourceExhaustedError,
      );
      await expect(db.analyze("items", { maxBytes: 1 })).rejects.toBeInstanceOf(
        ResourceExhaustedError,
      );
      expect((await db.explain(skew)).optimizer?.statistics).toBe("missing");
      const controller = new AbortController();
      controller.abort(new Error("analysis cancelled"));
      await expect(db.analyze("items", { signal: controller.signal })).rejects.toThrow(
        "analysis cancelled",
      );
      expect(db.getMetrics().resources.current.queries ?? 0).toBe(0);
    } finally {
      await db.close();
    }
  });

  it("accepts unchanged third-party driver contracts through shared configuration", async () => {
    const storage = new MemoryStorageDriver();
    const driver = {
      capabilities: { boundedReads: true },
      get: storage.get.bind(storage),
      put: storage.put.bind(storage),
      delete: storage.delete.bind(storage),
      list: storage.list.bind(storage),
    };
    const db = await createDatabase({
      driver,
      database: { optimizer: { strategy: "cost-based" } },
    });
    try {
      await db.defineCollection(schema);
      expect((await db.explain(skew)).optimizer?.requestedStrategy).toBe("cost-based");
    } finally {
      await db.close();
    }
  });

  it("copies statistics and bounds cache admission without mutating earlier entries on failure", async () => {
    const { db } = await fixture();
    const resources = new ResourceScope({ workingBytes: 1000000 });
    try {
      const stats = await db.analyze("items");
      const cache = new StatisticsCatalog(resources, 100000);
      cache.set(stats);
      expect(cache.get("items")).toEqual(stats);
      expect(() => cache.set({ ...stats, schemaSignature: "x".repeat(100000) })).toThrow(
        ResourceExhaustedError,
      );
      expect(cache.get("items")).toEqual(stats);
      cache.clear();
      expect(cache.get("items")).toBeUndefined();
    } finally {
      resources.close();
      await db.close();
    }
  });

  it("rejects invalid profiles and requires explicit prices for monetary scoring", () => {
    const unsupported = {
      strategy: "cost-based" as const,
      materialization: { strategy: "strict" },
    };
    expect(() => Reflect.apply(resolveOptimizerOptions, undefined, [unsupported])).toThrow(
      "materialization policies are unsupported",
    );
    expect(() =>
      resolveOptimizerOptions({
        storageProfile: { ...STORAGE_COST_PROFILES.s3, requestCost: NaN },
      }),
    ).toThrow("profile");
    expect(() => resolveOptimizerOptions({ objective: "monetary-cost" })).toThrow("prices");
    expect(
      resolveOptimizerOptions({
        objective: "monetary-cost",
        storageProfile: {
          ...STORAGE_COST_PROFILES.s3,
          requestPriceUsd: 0.000001,
          transferPricePerGbUsd: 0.01,
          monetaryUnitUsd: 0.000001,
        },
      }).objective,
    ).toBe("monetary-cost");
  });

  it.each(["json", "segmented"] as const)(
    "differentially qualifies %s predicates, sparse indexes, ordering and projections",
    async (recordFormat) => {
      const { db } = await fixture(undefined, recordFormat);
      try {
        await db.analyze("items");
        let seed = 0x5eed;
        const random = () => {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          return seed;
        };
        const predicates: QueryPredicate[] = [
          { type: "comparison", field: "active", operator: "eq", value: true },
          { type: "comparison", field: "category", operator: "eq", value: "rare" },
          { type: "comparison", field: "score", operator: "gte", value: 3 },
          { type: "isNull", field: "score" },
          { type: "isMissing", field: "score" },
          { type: "in", field: "category", values: ["common", "rare", "rare"] },
          { type: "in", field: "$id", values: ["001", "002", "002"] },
        ];
        await db.transaction(async (tx) => {
          for (let i = 0; i < 50; i++) {
            const left = predicates[random() % predicates.length]!;
            const right = predicates[random() % predicates.length]!;
            const where: QueryPredicate =
              i % 4 === 0
                ? { type: "not", predicate: left }
                : i % 3 === 0
                  ? { type: "or", predicates: [left, right] }
                  : { type: "and", predicates: [left, right] };
            const query: LogicalQuery = {
              collection: "items",
              where,
              projection: ["category", "score"],
              orderBy: [{ field: "score", direction: i % 2 ? "ASC" : "DESC" }],
              limit: 7,
            };
            const context = tx.createQueryContext();
            try {
              const reference = await collect(new ReferenceQueryExecutor().execute(context, query));
              const baseline = new PlanCompiler().compile(
                new RuleBasedPlanner().plan(query, context.catalog),
                context.catalog,
              );
              expect(await collect(tx.query(query, baseline)), JSON.stringify(query)).toEqual(
                reference,
              );
              expect(await collect(tx.query(query))).toEqual(reference);
            } finally {
              context.close();
            }
          }
          for (const query of [
            grouped,
            {
              ...grouped,
              relational: {
                select: [{ type: "field" as const, field: "score", alias: "score" }],
                distinct: true,
              },
              orderBy: [{ field: "score", direction: "ASC" as const }],
            },
          ]) {
            const context = tx.createQueryContext();
            try {
              expect(await tx.aggregateAll(query)).toEqual(
                await collect(new ReferenceQueryExecutor().aggregate(context, query)),
              );
            } finally {
              context.close();
            }
          }
        });
      } finally {
        await db.close();
      }
    },
  );
});
