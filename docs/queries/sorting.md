<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Sorting

Use orderBy(field, "ASC" | "DESC"). Raw aggregate ordering references selected aliases, such as revenue, rather than repeating expression strings. Multiple Core ordering fields are supported. Null compares using existing scalar ordering; descending reverses it. Relational ORDER BY with LIMIT uses a bounded heap and deterministic result-value tie breaks. Without a limit, result sorting consumes budgeted memory. Entity sorts retain their existing configured spill policy; relational sort does not use entity spill stores.

Entity sorts can hold up to and including `maxSortRowsInMemory` rows within the working-memory budget. An additional row requires a spill store or the sort fails with `QueryMemoryLimitError`. The byte budget can trigger an earlier spill.

For example, the [analytics fixture](../examples/analytics.ts) groups comment scores by node, filters the resulting `total`, then orders that output alias:

```ts
const rows = await base.having("total", "gte", 4).orderBy("total", "DESC").limit(2).getRawMany();
```

For totals 6 and 4, the first row is the node with total 6. The limit applies after grouping and HAVING, so it selects result groups rather than truncating the input comments. Inspect [EXPLAIN](optimization.md) when ordering or grouping large result sets.
