<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Batched index joins

Reduce repeated lookups without changing relational cardinality.

## Decision and implementation

BatchedIndexJoin groups source keys, uses indexed target lookup windows and retains bounded match/cache state. Qualified bindings support chained joins. LEFT joins create unmatched null bindings after ON filtering. Entity JoinedRoots hydrates complete graphs after relational filtering.

## Correctness, failure and cost

All stages share the QueryContext snapshot and overlay. Multiple to-many matches multiply relational rows; entity root counts deduplicate separately. Large match groups fail memory admission rather than spill. Safe covered target predicates can reject candidates before fetch.

## Implementation evidence

- [Source](../../packages/core/src/query/executor/operators/batched-index-join.ts)
- [Tests](../../packages/core/src/__test__/query/batched-index-join.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
