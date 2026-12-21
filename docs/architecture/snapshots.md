<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Snapshot management

Keep multi-stage reads on one consistent generation.

## Decision and implementation

A snapshot carries manifest roots and the observed storage version. QueryContext shares catalog, pending writes and bounded page caches across scans, joins and aggregates. Pessimistic contexts capture a protected snapshot after initial ownership.

## Correctness, failure and cost

Ownership, deadlines and close/cancellation guard access, including cached reads. Optional snapshot advancement validates existing dependencies and rejects active queries/predicates or other incompatible state. Distributed snapshot pinning is not implemented; shared-storage deletion remains restricted.

## Implementation evidence

- [Source](../../packages/core/src/query/context/query-context.ts)
- [Tests](../../packages/core/src/__test__/schema/schema-concurrency.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
