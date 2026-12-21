<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Schema evolution

Publish transformed data, catalog and migration evidence together.

## Decision and implementation

Core stages catalog replacement and validates final records, unique indexes and foreign keys. MigrationRunner checks expected predecessor/snapshot and writes protected history in the same transaction. Changed indexes can use scan/sort paths before commit.

## Correctness, failure and cost

No callback replay or implicit partial commit occurs. Required backfills/type conversions need explicit transformations. Schema-only transactions can rebase only when dependencies allow it. Affected records and transformed writes consume transaction memory; coordinate incompatible application writers.

## Implementation evidence

- [Source](../../packages/migrations/src/runner.ts)
- [Tests](../../packages/core/src/__test__/schema/schema-evolution.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
