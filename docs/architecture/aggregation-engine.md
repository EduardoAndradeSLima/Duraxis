<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Aggregation engine

Compute native relational results without retaining every input document.

## Decision and implementation

Reusable kernels initialize, accumulate, merge and finalize. Compatible states fuse SUM/AVG on the same decoded field. GlobalAggregate maintains accumulators, StreamingGroupAggregate emits one contiguous group at a time, and HashAggregate stores canonical typed keys. DISTINCT has ordered and hash strategies.

## Correctness, failure and cost

Counts ignore null/missing except COUNT(*); empty global aggregation emits one record. Neumaier summation reduces cancellation error and rejects non-finite results. Distinct sets, group keys and states are accounted. Hash cardinality and IEEE-754 arithmetic remain explicit limits.

## Implementation evidence

- [Source](../../packages/core/src/query/executor/operators/relational-operators.ts)
- [Tests](../../packages/core/src/__test__/query/aggregate.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)

## Choosing state and ordering

A global aggregate processes its input in one traversal and retains accumulator state, with additional distinct-value state only where required. For grouping, the planner may choose streaming aggregation when the input order proves equal composite group keys contiguous; the operator keeps the active group and emits it at the boundary. Otherwise hash aggregation retains a typed key and state per group until input ends. Both paths normalize missing group values to null and consume relational joined rows rather than hydrated root entities.

COUNT(*) includes every input row, whereas COUNT(field) and other aggregates ignore null or missing values. An empty global input emits one row; an empty grouped input emits none. DISTINCT sets and hash groups grow with cardinality and are charged to resource scopes; exceeding a budget fails the query rather than returning partial aggregates. Full sort and upstream joins may still retain state even when group aggregation streams. See [physical execution](physical-execution.md) and the [native analytics example](../guides/native-analytics.md) for an observable covered scan.
