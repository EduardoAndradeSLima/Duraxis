<p align="center">
  <img src="../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Architecture

# Persistence architecture you can inspect

Duraxis puts its execution engine inside the application and keeps physical storage behind a versioned object contract. Core, ORM and NestJS are entry points into one transaction and query system.

## From application change to published state

A transaction captures a consistent view, stages records and indexes, validates dependencies, and prepares immutable objects. One conditional Control Head update publishes the new roots. A rejected comparison is different from a lost response; durable outcome evidence supports deliberate reconciliation.

## Native queries, shared context

The planner selects restrictive indexed access and proves coverage before avoiding document reads. Batched joins, residual filtering, aggregation, HAVING, projection, DISTINCT, ordering and limits preserve relational semantics. Engine resource scopes own caches, groups, distinct sets and result buffers.

## Physical storage remains a choice

Memory is process-local and volatile. Disk owns a local directory and journal. S3 uses conditional ETags and protected envelopes for cooperating writers. Driver-specific operations and failure assumptions stay visible.

## Explore the mechanisms

Read [publication](../docs/architecture/conditional-publication.md), [B+Trees](../docs/architecture/bplus-tree.md), [aggregation](../docs/architecture/aggregation-engine.md), [record ownership](../docs/architecture/distributed-locks.md) and [security](../docs/architecture/security-architecture.md). Semantic assets: architecture-overview, storage-architecture, transaction-flow, query-engine. These identifiers prescribe concepts, not appearance.

Current optimizer implementation adds cost-based access ranking, collection-aware statistics
maintenance and adaptive complete/index/segmented-field retrieval. Segmented storage
is an optional V1 document encoding; all manifests remain format 1. Entity relationship bindings
remain complete. See [query optimization](../docs/queries/optimization.md) for supported behavior,
configuration and upgrade requirements. The published-baseline capability catalog remains a
record of its stated revision; this working-tree addition is prepared for release through Changesets.
