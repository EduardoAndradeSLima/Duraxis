<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Conditional publication

Make atomic visibility independent of a dedicated database server.

## Decision and implementation

Writers prepare immutable objects and update the existing manifest/control key using an observed version. Known CAS rejection reloads state and validates dependencies; a lost response is reconciled instead of interpreted as failure.

## Correctness, failure and cost

Storage conditions must be real atomic comparisons, not read-then-write emulation. Data and index roots become visible together. This provides the publication primitive for migrations and leases; it does not transactionally include remote HTTP side effects.

## Implementation evidence

- [Source](../../packages/core/src/commit/publish-control-head.ts)
- [Tests](../../packages/core/src/__test__/persistence/core-preparation.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
