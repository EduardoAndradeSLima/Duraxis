<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Copy-on-write B+Tree

Retain readable snapshots while indexes change.

## Decision and implementation

The B+Tree builds replacement nodes on modified paths and preserves unchanged subtrees. Split and merge operations maintain ordered leaves and branch separator invariants. Roots identify immutable generations, and bounded node caches reduce repeated reads.

## Correctness, failure and cost

Old roots remain readable until safe reclamation. Node integrity, ordering and structural validation fail on malformed objects. Updates cost path reads/writes rather than rewriting the entire tree; fanout, caches and batch mutation shape affect I/O.

## Implementation evidence

- [Source](../../packages/core/src/indexes/bptree/bptree.ts)
- [Tests](../../packages/core/src/indexes/__test__/bptree.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
