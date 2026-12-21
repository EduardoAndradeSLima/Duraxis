<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Streaming results

database.aggregate and transaction.aggregate return AsyncIterable relational rows. ORM streamRaw preserves inference; materializing aggregateAll/getRawMany additionally enforce result budgets. Use for-await and break/return to trigger cleanup. AbortSignal cancels supported execution. A transaction stream must be fully consumed while its context is active; iteration after closure rejects. Global accumulators retain state instead of input rows, and ordered grouping retains the active group. Hash grouping, DISTINCT, joins, sorting and pending writes may require bounded retained state; streaming is not a promise of constant total process memory.

In the [Workspace analytics fixture](../examples/analytics.ts), consume the raw projection as it arrives:

```ts
// Excerpt: `comments` is the initialized transaction-bound Workspace repository.
for await (const row of comments
  .createQueryBuilder("c")
  .select({ node: "c.nodeId" })
  .where("c.documentId", "eq", "d1")
  .streamRaw()) {
  console.log(row.node);
}
```

The seeded example yields `n1`, `n1`, and `n2`; without explicit ordering, do not depend on that sequence. If the query is made through a transaction-scoped repository, create and consume the iterator inside the transaction callback. Stopping a `for await` loop early closes the iterator; propagate errors rather than treating an incomplete stream as a complete result.
