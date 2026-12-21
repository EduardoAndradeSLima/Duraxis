<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Primary and secondary indexes

Find identities and indexed values from committed roots.

## Decision and implementation

PrimaryIndex maps logical record keys to immutable document references. SecondaryIndexManager encodes typed scalar/composite keys, direction and primary suffixes for nonunique entries. Documents and index roots publish atomically; sparse missing components are omitted.

## Correctness, failure and cost

Unique validation and index consistency checks guard agreement with documents. Null differs from missing. Index-only decoding reuses persisted keys rather than storing redundant field copies. Pending writes shadow committed identities before merge.

## Implementation evidence

- [Source](../../packages/core/src/indexes/secondary/secondary-index-manager.ts)
- [Tests](../../packages/core/src/__test__/query/indexed-engine.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)

## Roots, keys and access

The [copy-on-write B+Tree](bplus-tree.md) creates new nodes along changed paths instead of modifying pages reachable from an older snapshot. A primary lookup resolves an identity to its document reference; a secondary scan traverses ordered encoded keys and recovers indexed scalar values and, where needed, the primary-key suffix. Composite index ordering permits equality prefixes followed by ordered range access. Direction and scalar encoding must agree with the index schema.

An index entry is not proof that every document is represented: secondary entries omit records with missing indexed components. The planner must prove both field and row coverage before using keys as complete query input. Pending updates and deletes shadow committed entries, while pending inserts and changed keys merge into the transaction's view. These checks make an index-only path correct, but decoding, tree visits and transaction overlays still consume resources. See [index coverage](index-coverage.md), [physical execution](physical-execution.md) and [query optimization](../queries/optimization.md).
