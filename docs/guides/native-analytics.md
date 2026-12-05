<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Process data with native aggregates

Compute comment summaries using typed raw results, then inspect whether a composite index avoids document reads. Run streaming queries within the lifetime of their transaction. Hash grouping and DISTINCT grow with cardinality until the configured budget is reached; SUM and AVG use compensated floating-point arithmetic.

## Reproducible Workspace analytics

The [complete application](../examples/analytics.ts) imports the shared [Workspace entities](../examples/workspace-model.ts), creates a local Memory database and inserts three comments for document `d1`:

| nodeId | score | body   |
| ------ | ----: | ------ |
| n1     |     2 | Review |
| n1     |     4 | Review |
| n2     |     4 | Review |

It filters on `documentId`, projects `nodeId`, groups by it and selects COUNT(*), COUNT DISTINCT(score), SUM, AVG, MIN and MAX. HAVING retains totals at least four; ORDER BY total DESC and LIMIT 2 yield:

```json
[
  {
    "node": "n1",
    "count": 2,
    "different": 2,
    "total": 6,
    "average": 3,
    "minimum": 2,
    "maximum": 4
  },
  { "node": "n2", "count": 1, "different": 1, "total": 4, "average": 4, "minimum": 4, "maximum": 4 }
]
```

Build the result from the transaction-aware comment repository:

```ts
const rows = await comments
  .createQueryBuilder("c")
  .select({ node: "c.nodeId" })
  .count("*", "count")
  .countDistinct("c.score", "different")
  .sum("c.score", "total")
  .avg("c.score", "average")
  .min("c.score", "minimum")
  .max("c.score", "maximum")
  .where("c.documentId", "eq", "d1")
  .groupBy(["c.nodeId"])
  .having("total", "gte", 4)
  .orderBy("total", "DESC")
  .limit(2)
  .getRawMany();
```

`where` selects input rows, while `having` filters completed groups. Ordering refers to the selected `total` alias and the limit applies to groups. The application also asserts DISTINCT node projections and iterates a filtered `streamRaw()` query. The score aggregate requires document data because the composite index contains documentId and nodeId, not score. A separate covered grouped count uses that index: `database.explain` verifies `indexOnly`, and the `onMetrics` callback asserts zero document reads. A count on `body` requires three document reads in this local fixture. Those are measured operation counts for these inputs, not a cloud-cost claim.

Build the repository and run `pnpm validate:docs:examples`; expected output includes `Analytics example passed: covered document reads 0; materialized reads 3`. In an application project, copy both source files, install Core, ORM and Memory packages, compile using the [TypeScript settings](../getting-started/installation.md), then run the emitted analytics file. No S3 service is accessed. For higher-cardinality data, set budgets deliberately and monitor actual metrics; hash grouping and DISTINCT can exhaust configured working memory.
