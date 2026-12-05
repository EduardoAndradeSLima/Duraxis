<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Native aggregation

Use count, countDistinct, sum, avg, min and max with named output aliases. groupBy/addGroupBy establish keys, HAVING filters output aliases, distinct deduplicates projected records, and ordering/limit apply afterward. `getRawOne`, `getRawMany` and `streamRaw` execute in Core.

COUNT(*) counts every qualifying relational row. COUNT(field) and COUNT DISTINCT ignore null/missing arguments; SUM/AVG/MIN/MAX do too. Empty global input returns one record (count zero, other aggregates null); empty grouped input returns none. Missing grouping keys share the null group. COUNT is number, SUM/AVG are number | null; MIN/MAX preserve supported scalar type with nullability.

SUM/AVG use compensated IEEE-754 arithmetic and reject overflow/non-finite results. Counts reject unsafe integer overflow. Define covering indexes to enable index-only plans; multiple accumulators share a traversal and field decoding. [Executable examples](../examples/standalone.ts), [engine architecture](../architecture/aggregation-engine.md) and [measured evidence](../performance/aggregations.md) provide the complete path.
