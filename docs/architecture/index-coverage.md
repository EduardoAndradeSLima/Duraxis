<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Index coverage

Prove when encoded entries can replace document retrieval.

## Decision and implementation

Required-field analysis includes WHERE, projections, grouping, aggregate arguments and per-alias join keys/predicates. Coverage also proves all relevant rows exist in the index. Primary keys can serve counts; secondary keys supply indexed values and suffix IDs.

## Correctness, failure and cost

Required fields alone are insufficient for sparse indexes. Some global aggregates prove omitted values contribute nothing; grouped COUNT(*) does not. Schema changes and non-coverable Unicode surrogate strings can require document fallback. Actual metrics verify execution rather than relying only on eligibility.

## Implementation evidence

- [Source](../../packages/core/src/query/planner/relational-planning.ts)
- [Tests](../../packages/core/src/__test__/query/aggregate.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
