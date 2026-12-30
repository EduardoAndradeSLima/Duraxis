<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# @duraxis/nestjs changelog

Entries below preserve historical release notes, including initial-publication assessments. Current maturity and maintenance are governed by the [stability contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/stability.md) and [release policy](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/contributing/release-policy.md).

## 1.0.9

### Patch Changes

- Updated dependencies [e130101]
  - @duraxis/core@1.6.0
  - @duraxis/orm@1.2.2

## 1.0.8

### Patch Changes

- Updated dependencies [6d76457]
  - @duraxis/core@1.5.0
  - @duraxis/orm@1.2.1

## 1.0.7

### Patch Changes

- Updated dependencies [6124bab]
  - @duraxis/core@1.4.0
  - @duraxis/orm@1.2.0

## 1.0.6

### Patch Changes

- Updated dependencies [23063a7]
  - @duraxis/core@1.3.0
  - @duraxis/orm@1.1.1

## 1.0.5

### Patch Changes

- Updated dependencies [c61f99e]
  - @duraxis/core@1.2.0
  - @duraxis/orm@1.1.0

## 1.0.4

### Patch Changes

- Updated dependencies [2dbd87e]
  - @duraxis/core@1.1.3
  - @duraxis/orm@1.0.4

## 1.0.3

### Patch Changes

- Updated dependencies [4bf4a92]
  - @duraxis/core@1.1.2
  - @duraxis/orm@1.0.3

## 1.0.2

### Patch Changes

- eb8ec08: Restore interrupted stable S3 namespaces in place through explicitly confirmed offline ownership recovery with read-only Core integrity and transaction-outcome validation and a conditional ownership release. Preserve data and the existing ownership format, retain ambiguous mutations, and release after definitive failures. Add CLI inspection/dry-run/recovery without a mandatory S3 dependency, SIGTERM migration cancellation, original-error preservation, and scoped Nest bootstrap cleanup for unrelated provider failures.

  Handle rejected administrative operations without secondary unhandled rejections. Preserve cleanup failures and unknown mutation outcomes ahead of cancellation in both human and JSON diagnostics, retaining all original causes and awaiting admitted publications within their request deadlines.

  Bound administrative verification with four physical read workers, the existing shared buffer budget, a verification deadline and complete inventory comparisons. Verify tombstones explicitly and reject missing or duplicated inventory objects. These internal safety limits add no public configuration or persistence format.

  Drain concurrent Nest bootstrap initialization and close ready connections without waiting for slower providers, retaining original cleanup errors and releasing tracking references. Generate scoped Nest bootstrap entry points and qualify cooperative and forced restarts with the actual Nest CLI watch runner.

- Updated dependencies [eb8ec08]
  - @duraxis/core@1.1.1
  - @duraxis/orm@1.0.2

## 1.0.1

### Patch Changes

- Updated dependencies [a5b7086]
  - @duraxis/core@1.1.0
  - @duraxis/storage@1.1.0
  - @duraxis/orm@1.0.1

## 1.0.0

### Major Changes

- 614eb5c: Establish Duraxis 1.0.0 as the first stable API and persistence baseline. All 0.x releases were
  beta releases; their databases, formats, metadata, configurations and deprecated APIs have no
  compatibility guarantee. Every internal versioned persistence format starts at V1 with distinct
  stable identities. Use fresh Disk directories or S3 namespaces. Incompatible or unmarked storage
  is rejected before initialization, repair, reclamation or publication; no beta conversion is provided.

  Remove data-only Control Head conversion, optional beta outcome-root/lease-count variants,
  legacy history-based outcome lookup, raw-key cursor aliases and beta S3 layout reconstruction.
  Preserve current-format journal crash recovery, fencing, checksums, resource bounds, encrypted
  cursors, authoritative outcome evidence and stable V1 backup/restoration. S3 defaults to one
  owning runtime; experimental shared operation uses the same stable V1 representation and requires
  explicit opt-in. Destructive S3 GC remains disabled. No dependency or distributed coordination
  infrastructure is introduced. See docs/contributing/release-scope-1.0.0.md for qualification gates.

  All nine public packages are proposed together for 1.0.0. Private packages remain private.
  Publication remains NO-GO pending external qualification; no package publication is authorized.

### Patch Changes

- Updated dependencies [614eb5c]
  - @duraxis/storage@1.0.0
  - @duraxis/core@1.0.0
  - @duraxis/orm@1.0.0

## 0.10.0

### Minor Changes

- c1cdd2b: Add native relational projections and aggregation with grouped and global COUNT, COUNT DISTINCT, SUM, AVG, MIN and MAX, HAVING, DISTINCT, streaming raw results, index-only access, transaction overlays, covered batched joins, late materialization and bounded Top-K ordering. Expose inferred immutable ORM builders and transaction-aware NestJS raw execution. Keep independent default and named module registrations distinct on supported NestJS 10 runtimes. Retain the existing persistent index format and entity query behavior.

### Patch Changes

- Updated dependencies [c1cdd2b]
  - @duraxis/core@0.11.0
  - @duraxis/orm@0.11.0

## 0.9.2

### Patch Changes

- f2a19d2: Bind transaction managers to provider instances with an immutable, non-enumerable symbol so transparent instrumentation proxies share transactional readiness. Reject conflicting or invalid bindings and prevent duplicate transaction boundaries in metadata-preserving external wrappers.

## 0.9.1

### Patch Changes

- Updated dependencies [235cbeb]
  - @duraxis/core@0.10.1
  - @duraxis/storage@0.2.2
  - @duraxis/orm@0.10.1

## 0.9.0

### Minor Changes

- c671c64: Add native batched index joins with composite-prefix lookup traversal, bounded record-read concurrency and caches, shared snapshots and transaction overlays, root graph pagination, and join-aware explain output.

  ORM query builders accumulate typed entity aliases and support inner/left relationship joins, nested and multiple joins, joined filters/order/projections, and explicit indexed equality joins. Repository relations now execute through one Core join query. Remove the public RelationLoader execution API. QueryBuilder's alias generic and mutation builder interfaces change. Joined pessimistic locking and joined mutation builders are rejected. Missing target indexes and indexes unavailable in the captured snapshot are rejected instead of scanning.

  NestJS transaction-aware repositories preserve the root alias and replay join methods and batch/cache options against the resolved transaction repository.

  Share versioned decorator metadata between ESM and CommonJS exports so mixed-module entities can be discovered and joined by packaged applications.

### Patch Changes

- Updated dependencies [c671c64]
  - @duraxis/core@0.10.0
  - @duraxis/orm@0.10.0

## 0.8.0

### Minor Changes

- c671c64: Add native batched index joins with composite-prefix lookup traversal, bounded record-read concurrency and caches, shared snapshots and transaction overlays, root graph pagination, and join-aware explain output.

  ORM query builders accumulate typed entity aliases and support inner/left relationship joins, nested and multiple joins, joined filters/order/projections, and explicit indexed equality joins. Repository relations now execute through one Core join query. Remove the public RelationLoader execution API. QueryBuilder's alias generic and mutation builder interfaces change. Joined pessimistic locking and joined mutation builders are rejected. Missing target indexes and indexes unavailable in the captured snapshot are rejected instead of scanning.

  NestJS transaction-aware repositories preserve the root alias and replay join methods and batch/cache options against the resolved transaction repository.

  Share versioned decorator metadata between ESM and CommonJS exports so mixed-module entities can be discovered and joined by packaged applications.

### Patch Changes

- Updated dependencies [c671c64]
  - @duraxis/core@0.9.0
  - @duraxis/orm@0.9.0

## 0.7.1

### Patch Changes

- Updated dependencies [0887253]
  - @duraxis/core@0.8.0
  - @duraxis/orm@0.8.0

## 0.7.0

### Minor Changes

- 6c709d2: Introduce index-aware update and delete mutations for single records, multiple records, primary-key lists, and heterogeneous batches.

  - **Core:** Add `updateOne`, `updateMany`, `deleteOne`, `deleteMany`, `updateByIds`, `deleteByIds`, `updateBatch`, and `deleteBatch` transaction APIs. Support synchronous and asynchronous iterable inputs, indexed access-path enforcement, mutation explanations and metrics, affected-row limits, cancellation, configurable return values, and resource-bounded B+Tree batch processing. Integrate mutations with transaction locking, conflict detection, and referential integrity.
  - **ORM:** Expose the new mutation methods through repositories and query builders. Support atomic batches and independently committed chunked batches, including partial-commit reporting through `ChunkMutationError`.
  - **NestJS:** Make the new repository mutation methods and query-builder mutation execution transaction-aware, preserving write restrictions and transactional context handling.
  - **CLI:** Replace unnecessary dynamic imports with static imports and explicit type imports, without changing the command-line interface.

  **Breaking changes (`@duraxis/orm`):** `Repository.update(id, changes)` now returns `RepositoryMutationResult<TEntity>` instead of the updated entity. `Repository.delete(id)` now returns `RepositoryMutationResult<TEntity>` instead of a boolean. Consumers must inspect result counts such as `modifiedCount` or `deletedCount`, or request returned entities explicitly.

### Patch Changes

- Updated dependencies [6c709d2]
  - @duraxis/core@0.7.0
  - @duraxis/orm@0.7.0

## 0.6.1

### Patch Changes

- 9515d29: Deliver distributed record-level pessimistic locking, granular conflict detection, safe transaction rebasing, and dynamic lock acquisition before protected snapshot reads, optimized for Amazon S3.
- Updated dependencies [9515d29]
  - @duraxis/core@0.6.1
  - @duraxis/orm@0.6.1

## 0.6.0

### Minor Changes

- 4904b00: - Implemented PrimaryKeyCodec for encoding, decoding, and normalizing primary key values.
  - Introduced generation rules for document values, including support for UUID v7 and incremental strategies.
  - Added tests for generated values and schema evolution to ensure correctness of new features.
  - Created decorators for primary and generated columns in ORM to streamline entity definitions.
  - Enhanced validation for generation rules to prevent invalid configurations.

### Patch Changes

- Updated dependencies [4904b00]
  - @duraxis/core@0.6.0
  - @duraxis/orm@0.6.0

## 0.5.2

### Patch Changes

- Updated dependencies [bb8ec3f]
  - @duraxis/orm@0.5.1

## 0.5.1

### Patch Changes

- 4afd2a8: implement compatibility with the nestjs 12 version
- 4afd2a8: Align S3 integration test dependencies with the Nest 12 runtime used by the NestJS package, preventing duplicate framework injection tokens. Verify that Duraxis connection cleanup and hooks reject shutdown failures, while Nest 12 reports those hook errors through its logger and completes application shutdown. Document the framework shutdown behavior and shared-runtime requirement.

## 0.5.0

### Minor Changes

- 6377fde: Add framework-independent configuration and owned database/ORM factories, bounded decorated-entity discovery, and shared NestJS/CLI schema resolution. Initialize projects with one source-root configuration and direct AST-guided AppModule integration. Support static inspection/mutation, centralized named connections, registry-free generators and source/compiled deployments without runtime CLI dependencies. Use shared typed configuration across runtime and CLI, standard Nest feature modules, and authenticated encrypted cursors. Document storage, migration, discovery and lifecycle contracts.

### Patch Changes

- Updated dependencies [6377fde]
  - @duraxis/core@0.5.0
  - @duraxis/orm@0.5.0
  - @duraxis/storage@0.2.1

## 0.4.0

### Minor Changes

- a4bed1c: Harden bounded production pilots with hierarchical resource admission, query and transaction deadlines, tracked pending I/O, bounded materialization, weighted caches, incremental listings and journal replay, and verified single-owner garbage collection.

  Breaking pre-1.0 changes: Core requires bounded-read adapter capabilities; resource limits now reject oversized work; destructive S3 GC fails closed; encrypted expiring v3 cursors replace signed database cursors. Restart pagination and provision stable encryption keys. Tenant context checks strengthen application isolation but do not authorize raw storage access.

  Add conservative commit reconciliation and bounded atomic idempotency receipts without callback retries. Preserve manifest CAS, physical persistence formats and migration checksum identities. See docs/production-hardening.md for defaults, deployment constraints, receipt retention and remaining index/FK accounting limitations.

### Patch Changes

- Updated dependencies [a4bed1c]
  - @duraxis/core@0.4.0
  - @duraxis/storage@0.2.0
  - @duraxis/orm@0.4.0

## 0.3.0

### Minor Changes

- eb56e40: Add transactional collection alteration/removal, final-schema validation, schema-aware index rebuilding, and protected subsystem metadata. Add standalone ORM schema export and opt-in strict managed validation. Introduce the migration runtime and CLI with snapshots, schema comparison, atomic history, conservative rollback, baseline adoption, and recovery-aware publication. Document deployment sequencing and transaction memory limits.

### Patch Changes

- Updated dependencies [eb56e40]
  - @duraxis/core@0.3.0
  - @duraxis/orm@0.3.0

## 0.2.4

### Patch Changes

- 8c357b5: fix: padronize the published versions
- 8c357b5: adjust the release version
- 8c357b5: fix: padronize the published versions
- Updated dependencies [8c357b5]
- Updated dependencies [8c357b5]
  - @duraxis/core@0.2.2
  - @duraxis/orm@0.2.2
  - @duraxis/storage@0.1.2

## 0.2.3

### Patch Changes

- e6facc7: fix: padronize the published versions
- e6facc7: adjust the release version
- Updated dependencies [e6facc7]
  - @duraxis/core@0.2.1
  - @duraxis/orm@0.2.1
  - @duraxis/storage@0.1.1

## 0.2.2

### Patch Changes

- c8d2a63: adjust the release version

## 0.2.1

### Patch Changes

- 5b88773: adjust the release version

## 0.2.0

### Minor Changes

- 6123078: Add transactional foreign-key integrity, referential actions, ORM relationship decorators, batched relation loading, and ManyToMany association operations.

### Patch Changes

- Updated dependencies [6123078]
  - @duraxis/core@0.2.0
  - @duraxis/orm@0.2.0

## 0.1.2

### Patch Changes

- a447bb5: Activate declarative transactions automatically for standard Nest class providers using application-scoped property injection. Preserve provider identity and support singleton, transient and request scopes, lifecycle calls after injection, inherited metadata and self-invocation. Self-invocation now honors inner transaction boundaries; constructor-time transactions remain unsupported and are documented explicitly.

## 0.1.1

### Patch Changes

- 0b272bd: Improve disk storage ownership recovery and NestJS lifecycle management to safely handle abandoned locks and application restarts
- @duraxis/orm@0.1.0

This file is maintained by Changesets. Future releases will add versioned
entries automatically.
