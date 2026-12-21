<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Streaming and bounded execution

Make retained-state costs explicit.

## Decision and implementation

ResourceScope reservations account for caches, pending overlays, decoded values, groups, distinct sets, heaps and materialized outputs. Top-K maintains at most K sorted candidates after aggregation, while full relational sort uses budgeted memory.

## Correctness, failure and cost

ResourceExhaustedError ends execution explicitly. Streams can emit earlier groups before a later error and must be treated as failed when iteration throws. Streaming does not bound transaction write staging or total process RSS. Cancellation and iterator return release reservations.

## Implementation evidence

- [Source](../../packages/core/src/resources/resource-manager.ts)
- [Tests](../../packages/core/src/__test__/resources/resource-governance.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
