<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Filtering

Core predicates include comparison (eq/ne/gt/gte/lt/lte), IN, isNull, isMissing, AND, OR and NOT. Query Builder maps property/qualified paths to physical fields and validates values. Missing is not explicit null. Existing scalar comparison semantics apply, including ordered typed index keys; do not assume every SQL three-valued predicate rule. Predicate depth, node counts and IN sizes are bounded. Retain residual predicates when an index covers only part of a query.

## Filter the Workspace fixture

The [analytics example](../examples/analytics.ts) seeds comments with document ID `d1`, node IDs `n1`, `n1`, `n2`, and scores `2`, `4`, `4`. A builder query can filter the same declared paths:

```ts
const rows = await comments
  .createQueryBuilder("c")
  .select({ node: "c.nodeId" })
  .where("c.documentId", "eq", "d1")
  .distinct()
  .orderBy("node", "ASC")
  .getRawMany();
// [{ node: "n1" }, { node: "n2" }]
```

Here `comments` is the `Comment` repository created by the example. Builders are immutable: store the returned builder when adding another predicate. `andWhere` and `orWhere` combine conditions; use grouped predicate methods when precedence matters. Core logical predicates expose explicit `isNull` and `isMissing` forms: an absent field is not the same stored value as an explicit null. An index can narrow candidates while the executor still evaluates the complete residual predicate. Check the selected path using `explain()` and validate actual document retrieval with Core query metrics.

The code is an illustrative fragment of the executable example; the full example tests DISTINCT results, filtering, streaming and grouped aggregates. Continue to [sorting](sorting.md) and [pagination](pagination.md).
