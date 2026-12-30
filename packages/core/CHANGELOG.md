<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# @duraxis/core changelog

Entries below preserve historical release notes, including initial-publication assessments. Current maturity and maintenance are governed by the [stability contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/stability.md) and [release policy](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/contributing/release-policy.md).

## 1.6.0

### Minor Changes

- e130101: Use the experimental `DuraxisDatabase.inspectEncryptionKeyReferences(keyId)` to count stored values and schema declarations that depend on a field encryption key. Set `maxRecords` to inspect the current snapshot in resumable batches.

  The report covers the current snapshot and local default key. Retain keys required by other instances, older snapshots and backups. No migration or storage format change is required.

## 1.5.0

### Minor Changes

- 6d76457: Set `encryption.activeKeyId` on `DuraxisDatabase` to select the default key for new or changed encrypted values. An explicit field `keyId` takes precedence. Omitting `activeKeyId` preserves the existing first-key default.

  Changing the active key leaves existing ciphertext unchanged. Retain historical keys for records and backups that reference them. No migration or storage format change is required.

## 1.4.0

### Minor Changes

- 6124bab: Enable experimental randomized field encryption in Core and ORM. Configure named 32-byte keys on `DuraxisDatabase` and request plaintext explicitly with `decrypt`. Document queries omit encrypted fields by default. Partial updates preserve unchanged encrypted values.

  Each encrypted value stores its format version and key identifier. Retain the corresponding keys when reopening or restoring a database. Existing collections require no migration unless you opt in. Enabling encryption on an existing plaintext field requires a separate migration and is currently rejected. Storage driver contracts, Node.js requirements and peer dependencies are unchanged.

## 1.3.0

### Minor Changes

- 23063a7: Add the explicit experimental APSE physical storage runtime, transactional binary
  layouts, root-bound page policies, bounded physical optimization and authorized
  reorganization/migration APIs. CPSE remains the default with its existing persisted
  formats and public contracts. Add CLI physical migration and index reorganization
  commands. Migration requires isolated namespaces and verified exclusive ownership;
  real S3 and production qualification remain pending.
  Expose built-in and custom physical codec selection through `DuraxisDatabaseOptions` and the shared `@duraxis/core/codecs` contracts. CPSE and APSE retain their existing defaults, while persisted codec identities reject incompatible compositions.

## 1.2.0

### Minor Changes

- c61f99e: Add experimental randomized field encryption metadata for schema validation and export. Runtime activation is blocked until encrypted persistence is available.

## 1.1.3

### Patch Changes

- 2dbd87e: Fix cursor pagination incorrectly counting lookahead rows and unselected document fields against result budgets. Return an empty page when the requested limit is zero.

## 1.1.2

### Patch Changes

- 4bf4a92: Fix cursor pagination skipping rows when a sort field is missing on some records and explicitly null on others.

## 1.1.1

### Patch Changes

- eb8ec08: Restore interrupted stable S3 namespaces in place through explicitly confirmed offline ownership recovery with read-only Core integrity and transaction-outcome validation and a conditional ownership release. Preserve data and the existing ownership format, retain ambiguous mutations, and release after definitive failures. Add CLI inspection/dry-run/recovery without a mandatory S3 dependency, SIGTERM migration cancellation, original-error preservation, and scoped Nest bootstrap cleanup for unrelated provider failures.

  Handle rejected administrative operations without secondary unhandled rejections. Preserve cleanup failures and unknown mutation outcomes ahead of cancellation in both human and JSON diagnostics, retaining all original causes and awaiting admitted publications within their request deadlines.

  Bound administrative verification with four physical read workers, the existing shared buffer budget, a verification deadline and complete inventory comparisons. Verify tombstones explicitly and reject missing or duplicated inventory objects. These internal safety limits add no public configuration or persistence format.

  Drain concurrent Nest bootstrap initialization and close ready connections without waiting for slower providers, retaining original cleanup errors and releasing tracking references. Generate scoped Nest bootstrap entry points and qualify cooperative and forced restarts with the actual Nest CLI watch runner.

## 1.1.0

### Minor Changes

- a5b7086: Introduce storage-aware cost-based query optimization with adaptive physical materialization.
  Support entity index-only access, combined index/field retrieval, authenticated native ranges,
  bounded directory reuse and automatic full/selective economic comparisons. Resolve official
  driver profiles automatically and retain Rule-Based access as the default and deterministic
  fallback. Expand cost-based ranking to cursors, existing batched joins, pending document changes
  and mandatory indexed-access policies without introducing new join algorithms.

  Add collection-aware statistics drift, weighted bounded sampling, controlled idle refresh,
  versioned non-sensitive advisory persistence, execution counters and EXPLAIN cost alternatives.
  Keep sampled cardinality advisory, restore known statistics drift without duplicate confidence
  penalties, rank unknown encodings conservatively, and distinguish normal complete reads from
  selective materialization fallbacks. Existing ORM, NestJS and shared configuration entry points
  inherit these database options.
  Complete entity relationship bindings and partial-entity save semantics remain intact.

  Segmented records are an optional document encoding within Duraxis V1; JSON and Rule-Based
  planning remain defaults. Manifests retain format 1. Older runtimes cannot read extended
  segmented references and may open or mutate a namespace before encountering one; use compatible
  readers, writers and administrative tools. Bounded `convertRecords()` batches preserve values
  and generated timestamps. Storage envelopes remain unchanged.

  Storage range capabilities are optional. Third-party drivers continue to use complete reads.
  Strict physical projection remains unavailable. S3 qualification uses a local SDK fixture and
  explicit simulations; no live AWS latency, billing or new topology guarantee is claimed.

### Patch Changes

- Updated dependencies [a5b7086]
  - @duraxis/storage@1.1.0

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

## 0.11.0

### Minor Changes

- c1cdd2b: Add native relational projections and aggregation with grouped and global COUNT, COUNT DISTINCT, SUM, AVG, MIN and MAX, HAVING, DISTINCT, streaming raw results, index-only access, transaction overlays, covered batched joins, late materialization and bounded Top-K ordering. Expose inferred immutable ORM builders and transaction-aware NestJS raw execution. Keep independent default and named module registrations distinct on supported NestJS 10 runtimes. Retain the existing persistent index format and entity query behavior.

## 0.10.1

### Patch Changes

- 235cbeb: Harden storage input ownership, directory persistence ordering, bounded descriptor reads and S3 object integrity. Disk uses a shallow shard layout and S3 uses physical envelope format 2; export JSON with the matching old adapter before upgrading existing 0.x data.

  Publish durable indexed transaction outcome evidence in the authoritative control-head CAS, retain terminal evidence across ownership cleanup and history checkpoints, and bound recovery, reachability, index validation and administrative I/O. Add incremental history verification and LIST-only physical S3 inventory for dry-run maintenance. Destructive shared-storage garbage collection remains unsupported and is a 1.0.0 release blocker; see docs/security-hardening-1.0.0.md before releasing.

- Updated dependencies [235cbeb]
  - @duraxis/storage@0.2.2

## 0.10.0

### Minor Changes

- c671c64: Add native batched index joins with composite-prefix lookup traversal, bounded record-read concurrency and caches, shared snapshots and transaction overlays, root graph pagination, and join-aware explain output.

  ORM query builders accumulate typed entity aliases and support inner/left relationship joins, nested and multiple joins, joined filters/order/projections, and explicit indexed equality joins. Repository relations now execute through one Core join query. Remove the public RelationLoader execution API. QueryBuilder's alias generic and mutation builder interfaces change. Joined pessimistic locking and joined mutation builders are rejected. Missing target indexes and indexes unavailable in the captured snapshot are rejected instead of scanning.

  NestJS transaction-aware repositories preserve the root alias and replay join methods and batch/cache options against the resolved transaction repository.

  Share versioned decorator metadata between ESM and CommonJS exports so mixed-module entities can be discovered and joined by packaged applications.

## 0.9.0

### Minor Changes

- c671c64: Add native batched index joins with composite-prefix lookup traversal, bounded record-read concurrency and caches, shared snapshots and transaction overlays, root graph pagination, and join-aware explain output.

  ORM query builders accumulate typed entity aliases and support inner/left relationship joins, nested and multiple joins, joined filters/order/projections, and explicit indexed equality joins. Repository relations now execute through one Core join query. Remove the public RelationLoader execution API. QueryBuilder's alias generic and mutation builder interfaces change. Joined pessimistic locking and joined mutation builders are rejected. Missing target indexes and indexes unavailable in the captured snapshot are rejected instead of scanning.

  NestJS transaction-aware repositories preserve the root alias and replay join methods and batch/cache options against the resolved transaction repository.

  Share versioned decorator metadata between ESM and CommonJS exports so mixed-module entities can be discovered and joined by packaged applications.

## 0.8.0

### Minor Changes

- 0887253: Add native JSON columns with validated, independent literal defaults and centralized Unicode string and numeric constraints. Preserve JSON arrays through schema normalization and persistence, reject JSON keys/indexes/scalar query operations, and classify constraint evolution with atomic streaming validation of existing data.

## 0.7.0

### Minor Changes

- 6c709d2: Introduce index-aware update and delete mutations for single records, multiple records, primary-key lists, and heterogeneous batches.

  - **Core:** Add `updateOne`, `updateMany`, `deleteOne`, `deleteMany`, `updateByIds`, `deleteByIds`, `updateBatch`, and `deleteBatch` transaction APIs. Support synchronous and asynchronous iterable inputs, indexed access-path enforcement, mutation explanations and metrics, affected-row limits, cancellation, configurable return values, and resource-bounded B+Tree batch processing. Integrate mutations with transaction locking, conflict detection, and referential integrity.
  - **ORM:** Expose the new mutation methods through repositories and query builders. Support atomic batches and independently committed chunked batches, including partial-commit reporting through `ChunkMutationError`.
  - **NestJS:** Make the new repository mutation methods and query-builder mutation execution transaction-aware, preserving write restrictions and transactional context handling.
  - **CLI:** Replace unnecessary dynamic imports with static imports and explicit type imports, without changing the command-line interface.

  **Breaking changes (`@duraxis/orm`):** `Repository.update(id, changes)` now returns `RepositoryMutationResult<TEntity>` instead of the updated entity. `Repository.delete(id)` now returns `RepositoryMutationResult<TEntity>` instead of a boolean. Consumers must inspect result counts such as `modifiedCount` or `deletedCount`, or request returned entities explicitly.

## 0.6.1

### Patch Changes

- 9515d29: Deliver distributed record-level pessimistic locking, granular conflict detection, safe transaction rebasing, and dynamic lock acquisition before protected snapshot reads, optimized for Amazon S3.

## 0.6.0

### Minor Changes

- 4904b00: - Implemented PrimaryKeyCodec for encoding, decoding, and normalizing primary key values.
  - Introduced generation rules for document values, including support for UUID v7 and incremental strategies.
  - Added tests for generated values and schema evolution to ensure correctness of new features.
  - Created decorators for primary and generated columns in ORM to streamline entity definitions.
  - Enhanced validation for generation rules to prevent invalid configurations.

## 0.5.0

### Minor Changes

- 6377fde: Add framework-independent configuration and owned database/ORM factories, bounded decorated-entity discovery, and shared NestJS/CLI schema resolution. Initialize projects with one source-root configuration and direct AST-guided AppModule integration. Support static inspection/mutation, centralized named connections, registry-free generators and source/compiled deployments without runtime CLI dependencies. Use shared typed configuration across runtime and CLI, standard Nest feature modules, and authenticated encrypted cursors. Document storage, migration, discovery and lifecycle contracts.

### Patch Changes

- Updated dependencies [6377fde]
  - @duraxis/storage@0.2.1

## 0.4.0

### Minor Changes

- a4bed1c: Harden bounded production pilots with hierarchical resource admission, query and transaction deadlines, tracked pending I/O, bounded materialization, weighted caches, incremental listings and journal replay, and verified single-owner garbage collection.

  Breaking pre-1.0 changes: Core requires bounded-read adapter capabilities; resource limits now reject oversized work; destructive S3 GC fails closed; encrypted expiring v3 cursors replace signed database cursors. Restart pagination and provision stable encryption keys. Tenant context checks strengthen application isolation but do not authorize raw storage access.

  Add conservative commit reconciliation and bounded atomic idempotency receipts without callback retries. Preserve manifest CAS, physical persistence formats and migration checksum identities. See docs/production-hardening.md for defaults, deployment constraints, receipt retention and remaining index/FK accounting limitations.

### Patch Changes

- Updated dependencies [a4bed1c]
  - @duraxis/storage@0.2.0

## 0.3.0

### Minor Changes

- eb56e40: Add transactional collection alteration/removal, final-schema validation, schema-aware index rebuilding, and protected subsystem metadata. Add standalone ORM schema export and opt-in strict managed validation. Introduce the migration runtime and CLI with snapshots, schema comparison, atomic history, conservative rollback, baseline adoption, and recovery-aware publication. Document deployment sequencing and transaction memory limits.

## 0.2.2

### Patch Changes

- 8c357b5: fix: padronize the published versions
- 8c357b5: fix: padronize the published versions
- Updated dependencies [8c357b5]
- Updated dependencies [8c357b5]
  - @duraxis/storage@0.1.2

## 0.2.1

### Patch Changes

- e6facc7: fix: padronize the published versions
- Updated dependencies [e6facc7]
  - @duraxis/storage@0.1.1

## 0.2.0

### Minor Changes

- 6123078: Add transactional foreign-key integrity, referential actions, ORM relationship decorators, batched relation loading, and ManyToMany association operations.

This file is maintained by Changesets. Future releases will add versioned
entries automatically.
