<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Typed projections

Array-form select belongs to entity hydration and preserves its existing primary-key mapping rules. Object-form select maps output aliases to scalar property paths and works with addSelect and aggregate methods. Raw output has no synthetic primary key. Projected scalar values include null for missing/unmatched bindings. Unsafe or duplicate aliases are rejected at runtime and statically where practical. Declared JSON fields remain available through entity retrieval but are outside the scalar relational result model.

The [Workspace analytics example](../examples/analytics.ts) selects a scalar alias and counts comments in each node:

```ts
const rows = await comments
  .createQueryBuilder("c")
  .select({ node: "c.nodeId" })
  .count("*", "count")
  .where("c.documentId", "eq", "d1")
  .groupBy(["c.nodeId"])
  .getRawMany();
```

For its three seeded comments, the output is `[{ node: "n1", count: 2 }, { node: "n2", count: 1 }]` in unspecified order. This is a relational result, not a partially hydrated Comment. Fetch entities with repository methods when JSON metadata or relationship hydration is needed.
