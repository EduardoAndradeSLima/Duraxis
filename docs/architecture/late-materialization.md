<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Late materialization

Retrieve documents only after useful covered predicates pass.

## Decision and implementation

The compiler scans index candidates, applies safe covered conjuncts, then uses existing bounded document lookup windows and restores candidate order. Target joins perform the same candidate rejection before fetching remaining fields. Full residual WHERE/ON stays in place.

## Correctness, failure and cost

Only proven covered predicates move earlier; OR/NOT are retained conservatively. Limits remain after residual filtering/joins/aggregation. Pending writes shadow committed entries. Reduced document GETs trade key decoding and bounded bookkeeping for avoided object reads.

## Implementation evidence

- [Source](../../packages/core/src/query/executor/operators/index-only.ts)
- [Tests](../../packages/core/src/__test__/query/aggregate.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
