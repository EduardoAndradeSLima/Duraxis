<p align="center">
  <img src="../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Verified feature catalog

Generated from capabilities.json. Duraxis 1.0.0 is stable and generally available. Public packages are published; capability maturity and operational requirements are classified independently.

## Embedded transactional engine

ID: `embedded-engine`. **Run persistence inside the application.** Execute document and index operations directly in Node.js, with conditional publication rather than a separate database-server process.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Run persistence inside the application Retain the shared Core execution and lifecycle model.

Requirements: Choose a compatible driver; own application lifecycle and storage authorization.

[Documentation](../docs/architecture/transaction-engine.md) · [Source](../packages/core/src/database/duraxis-database.ts).

## Pluggable storage

ID: `pluggable-storage`. **Choose physical persistence.** Keep engine and ORM code while selecting Memory, Disk, S3 or a verified custom driver.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Choose physical persistence Retain the shared Core execution and lifecycle model.

Requirements: Driver formats, concurrency and durability differ; adapters must enforce bounded reads and conditions.

[Documentation](../docs/storage/choosing-a-driver.md) · [Source](../packages/storage/src/contracts/storage-driver.interface.ts).

## Memory Storage

ID: `memory-storage`. **Isolate application tests.** Create process-local volatile fixtures with the same query and transaction engine.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Isolate application tests Retain the shared Core execution and lifecycle model.

Requirements: Memory is volatile; independent instances do not share state.

[Documentation](../docs/storage/memory.md) · [Source](../packages/storage-memory/src/memory-storage.driver.ts).

## Disk Storage

ID: `disk-storage`. **Persist self-contained applications.** Use journaled local storage with exclusive directory ownership and explicit recovery.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Persist self-contained applications Retain the shared Core execution and lifecycle model.

Requirements: One directory owner; power-loss behavior depends on filesystem/device synchronization.

[Documentation](../docs/storage/disk.md) · [Source](../packages/storage-disk/src/async-disk-storage.driver.ts).

## Amazon S3 Storage

ID: `s3-storage`. **Persist an embedded runtime on S3.** Use protected S3 envelopes, opaque ETag conditions and the AWS credential provider chain for application-owned persistence.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Persist an embedded runtime on S3 Retain the shared Core execution and lifecycle model.

Requirements: Shared ownership is the default and permits reopening after forced termination without global ownership recovery. Configure ownership: "exclusive" explicitly for one owning runtime per encoded namespace. Interrupted exclusive ownership requires documented offline recovery. Configure IAM for conditional object access and namespace admission. Destructive S3 GC is unsupported. Concurrent shared writers remain experimental. Existing transaction lock, fencing and unknown-outcome recovery requirements still apply. Stable V1 formats remain unchanged; beta formats are rejected without conversion.

[Documentation](../docs/storage/amazon-s3.md) · [Source](../packages/storage-s3/src/s3-storage.driver.ts).

## Atomic publication

ID: `atomic-publication`. **Publish related changes together.** Documents, indexes, catalog and protected metadata become visible through one conditional head update.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Publish related changes together Retain the shared Core execution and lifecycle model.

Requirements: External side effects are outside the transaction; uncertain responses need reconciliation.

[Documentation](../docs/architecture/conditional-publication.md) · [Source](../packages/core/src/commit/publish-control-head.ts).

## Consistent snapshots

ID: `snapshots`. **Keep multi-stage queries coherent.** Read captured roots and pending transaction writes through one QueryContext.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Keep multi-stage queries coherent Retain the shared Core execution and lifecycle model.

Requirements: Finish streams before closure; predicates/catalog dependencies can conservatively conflict.

[Documentation](../docs/transactions/isolation.md) · [Source](../packages/core/src/query/context/query-context.ts).

## Optimistic transactions

ID: `optimistic-transactions`. **Validate concurrent business changes.** Track observed dependencies and permit compatible rebases without rerunning application callbacks.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Validate concurrent business changes Retain the shared Core execution and lifecycle model.

Requirements: Retry complete business operations deliberately, not every error.

[Documentation](../docs/transactions/optimistic-concurrency.md) · [Source](../packages/core/src/transactions/transaction.ts).

## Pessimistic record ownership

ID: `record-locks`. **Protect known record invariants.** Acquire dynamic identity locks in pessimistic write transactions or explicit transaction-bound selections.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Protect known record invariants Retain the shared Core execution and lifecycle model.

Requirements: Identity locking is not range/predicate locking; contention policies and budgets apply.

[Documentation](../docs/transactions/pessimistic-concurrency.md) · [Source](../packages/core/src/concurrency/record-lock-manager.ts).

## Leases and fencing

ID: `leases-fencing`. **Coordinate cooperating writers.** Validate ownership, lease and fencing state against the authoritative control CAS before publication.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Coordinate cooperating writers Retain the shared Core execution and lifecycle model.

Requirements: Expiry recovery requires an explicit clock-skew assumption and conditional revocation. Concurrent shared S3 writers remain experimental; explicitly exclusive namespace ownership does not expire or permit automatic failover.

[Documentation](../docs/architecture/leases-fencing.md) · [Source](../packages/core/src/concurrency/ownership-tables.ts).

## Commit outcome reconciliation

ID: `outcome-reconciliation`. **Resolve uncertainty with evidence.** Retain committed/terminal evidence and query status after lost publication acknowledgements.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Resolve uncertainty with evidence Retain the shared Core execution and lifecycle model.

Requirements: Unknown is not rollback; durable indexed evidence has no automatic pruning.

[Documentation](../docs/operations/unknown-outcomes.md) · [Source](../packages/core/src/recovery/outcome-table.ts).

## Typed ORM

ID: `typed-orm`. **Work in domain types.** Map decorator-based entities, repositories, relationships, generated values and constraints onto Core.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Work in domain types Retain the shared Core execution and lifecycle model.

Requirements: Compile legacy decorators and initialize metadata/schema before repository use.

[Documentation](../docs/orm/introduction.md) · [Source](../packages/orm/src/repository/repository.ts).

## Typed Query Builder

ID: `query-builder`. **Compose immutable queries.** Infer qualified entity paths and raw output aliases with fluent selection, filtering and aggregation.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Compose immutable queries Retain the shared Core execution and lifecycle model.

Requirements: SUM/AVG accept numeric properties; raw relational fields are declared scalars.

[Documentation](../docs/queries/query-builder.md) · [Source](../packages/orm/src/query/query-builder.ts).

## Native indexed joins

ID: `native-joins`. **Query relationships in one snapshot.** Execute batched INNER/LEFT equality joins with bounded caches and distinct entity/raw semantics.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Query relationships in one snapshot Retain the shared Core execution and lifecycle model.

Requirements: Indexed target prefixes, row multiplication and resource limits apply; joined locks rejected.

[Documentation](../docs/queries/joins.md) · [Source](../packages/core/src/query/executor/operators/batched-index-join.ts).

## Native aggregates

ID: `native-aggregations`. **Compute results before hydration.** Use COUNT, COUNT DISTINCT, SUM, AVG, MIN/MAX, GROUP BY, HAVING and DISTINCT in the engine.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Compute results before hydration Retain the shared Core execution and lifecycle model.

Requirements: Compensated IEEE-754 arithmetic; hash and distinct cardinality remain budgeted.

[Documentation](../docs/queries/aggregations.md) · [Source](../packages/core/src/query/executor/operators/relational-operators.ts).

## Index-only execution

ID: `index-only`. **Avoid eligible document retrieval.** Recover required values from encoded keys after proving both field and row coverage.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Avoid eligible document retrieval Retain the shared Core execution and lifecycle model.

Requirements: Sparse or non-coverable Unicode values and local schema changes can require document paths.

[Documentation](../docs/architecture/index-coverage.md) · [Source](../packages/core/src/query/planner/relational-planning.ts).

## Streaming raw results

ID: `streaming`. **Consume results incrementally.** Share iterator ownership, cancellation and transaction snapshots through AsyncIterable results.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Consume results incrementally Retain the shared Core execution and lifecycle model.

Requirements: Upstream joins/hash/sort and transaction writes can retain bounded state.

[Documentation](../docs/queries/streaming.md) · [Source](../packages/core/src/query/executor/query-executor.ts).

## Native batch mutations

ID: `batch-mutations`. **Control affected work and commit boundaries.** Execute indexed selections with affected-row limits, returning policies, atomic or independent chunks.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Control affected work and commit boundaries Retain the shared Core execution and lifecycle model.

Requirements: Chunked commits are independent; transaction-internal operations are atomic.

[Documentation](../docs/queries/batch-operations.md) · [Source](../packages/core/src/mutations/mutation-executor.ts).

## EXPLAIN and metrics

ID: `query-observability`. **Inspect planned and measured execution.** Report indexes, coverage, aggregation, boundary/Top-K strategies and actual query resource/storage counters.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Inspect planned and measured execution Retain the shared Core execution and lifecycle model.

Requirements: Logical reads/payload bytes differ from transport attempts and cloud cost.

[Documentation](../docs/operations/observability.md) · [Source](../packages/core/src/query/planner/explain.ts).

## Resource governance

ID: `resource-management`. **Bound admitted engine work.** Budget queries, writes, snapshots, iterators, retained state and traversal; fail explicitly on exhaustion.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Bound admitted engine work Retain the shared Core execution and lifecycle model.

Requirements: Accounted memory is not a hard process RSS cap.

[Documentation](../docs/operations/resource-budgets.md) · [Source](../packages/core/src/resources/resource-manager.ts).

## Transactional migrations

ID: `schema-migrations`. **Evolve application state with history.** Validate artifacts and expected schemas while publishing transformed records and protected migration history together.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Evolve application state with history Retain the shared Core execution and lifecycle model.

Requirements: One transaction per version; immutable artifact identity; coordinated incompatible writers.

[Documentation](../docs/migrations/workflow.md) · [Source](../packages/migrations/src/runner.ts).

## Project CLI

ID: `project-cli`. **Initialize one coherent persistence setup.** Generate shared configuration, inspect plans and administer migrations through the official scoped CLI.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Initialize one coherent persistence setup Retain the shared Core execution and lifecycle model.

Requirements: Trusted evaluated config; explicit live access; no cloud provisioning or implicit data-format upgrades.

[Documentation](../docs/cli/introduction.md) · [Source](../packages/cli/src/registry/command-registry.ts).

## NestJS integration

ID: `nestjs-integration`. **Keep persistence in injected services.** Resolve default/named repositories and transaction propagation through Nest provider/context lifecycle.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Keep persistence in injected services Retain the shared Core execution and lifecycle model.

Requirements: Supported aligned Nest 10/11/12; use managed class providers and consume streams before closure.

[Documentation](../docs/integrations/nestjs/introduction.md) · [Source](../packages/nestjs/src/transactions/transaction-aware.repository.ts).

## Generated values and timestamps

ID: `generated-values`. **Declare identity and lifecycle defaults.** Generate UUID/UUIDv7/increment identities, independent literal defaults and create/update timestamps.

Maturity: **stable**. Availability: published-in-1.0.0.

Benefits: Declare identity and lifecycle defaults Retain the shared Core execution and lifecycle model.

Requirements: Generated/default values remain subject to schema and immutable-column constraints.

[Documentation](../docs/orm/generated-values.md) · [Source](../packages/orm/src/decorators/primary-column.decorator.ts).

## Experimental capabilities

- Concurrent shared-engine S3 operation: **experimental**; Concurrent shared writers remain experimental; shared ownership is the default.

## Unsupported and future scope

- Distributed garbage collection: **planned**; no stable support or delivery date is implied.
- Automatic failover: **unsupported**; no stable support or delivery date is implied.
- Distributed high availability: **unsupported**; no stable support or delivery date is implied.
- Replication: **unsupported**; no stable support or delivery date is implied.
- Multi-region coordination: **unsupported**; no stable support or delivery date is implied.
- Horizontal engine scaling: **unsupported**; no stable support or delivery date is implied.
