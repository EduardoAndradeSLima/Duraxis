<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/storage-s3

Entries below preserve historical release notes, including initial-publication assessments. Current maturity and maintenance are governed by the [stability contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/stability.md) and [release policy](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/contributing/release-policy.md).

## 1.2.0

### Minor Changes

- a1c10f5: Improve S3 runtime lifecycle handling and eliminate process-level ownership conflicts during ordinary application restarts and hot reload.

  Introduce explicit `ownership: "exclusive" | "shared"` configuration, making shared ownership the default and removing the previous experimental `experimentalMultiRuntime` option.

  Reuse the existing persistent shared namespace marker to allow reopening after abrupt process termination without administrative ownership recovery or additional development commands.

  Preserve explicit exclusive ownership, conditional transaction publication, transaction fencing, unknown-outcome reconciliation, administrative recovery, and stable V1 persistence formats.

  Add regression coverage for repeated application restarts, forced process termination, transaction integrity, and standard NestJS watch-mode compatibility across supported platforms.

  Applications requiring exclusive runtime ownership must explicitly configure `ownership: "exclusive"`. Existing active exclusive namespaces must be safely released before transitioning to shared ownership.

  Concurrent shared writers remain experimental. Destructive S3 garbage collection remains unsupported.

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

## 0.3.2

### Patch Changes

- 235cbeb: Harden storage input ownership, directory persistence ordering, bounded descriptor reads and S3 object integrity. Disk uses a shallow shard layout and S3 uses physical envelope format 2; export JSON with the matching old adapter before upgrading existing 0.x data.

  Publish durable indexed transaction outcome evidence in the authoritative control-head CAS, retain terminal evidence across ownership cleanup and history checkpoints, and bound recovery, reachability, index validation and administrative I/O. Add incremental history verification and LIST-only physical S3 inventory for dry-run maintenance. Destructive shared-storage garbage collection remains unsupported and is a 1.0.0 release blocker; see docs/security-hardening-1.0.0.md before releasing.

- Updated dependencies [235cbeb]
  - @duraxis/storage@0.2.2

## 0.3.1

### Patch Changes

- 9515d29: Deliver distributed record-level pessimistic locking, granular conflict detection, safe transaction rebasing, and dynamic lock acquisition before protected snapshot reads, optimized for Amazon S3.

## 0.3.0

### Minor Changes

- 4904b00: - Implemented PrimaryKeyCodec for encoding, decoding, and normalizing primary key values.
  - Introduced generation rules for document values, including support for UUID v7 and incremental strategies.
  - Added tests for generated values and schema evolution to ensure correctness of new features.
  - Created decorators for primary and generated columns in ORM to streamline entity definitions.
  - Enhanced validation for generation rules to prevent invalid configurations.

## 0.2.2

### Patch Changes

- 4afd2a8: Align S3 integration test dependencies with the Nest 12 runtime used by the NestJS package, preventing duplicate framework injection tokens. Verify that Duraxis connection cleanup and hooks reject shutdown failures, while Nest 12 reports those hook errors through its logger and completes application shutdown. Document the framework shutdown behavior and shared-runtime requirement.

## 0.2.1

### Patch Changes

- 6377fde: Add framework-independent configuration and owned database/ORM factories, bounded decorated-entity discovery, and shared NestJS/CLI schema resolution. Initialize projects with one source-root configuration and direct AST-guided AppModule integration. Support static inspection/mutation, centralized named connections, registry-free generators and source/compiled deployments without runtime CLI dependencies. Use shared typed configuration across runtime and CLI, standard Nest feature modules, and authenticated encrypted cursors. Document storage, migration, discovery and lifecycle contracts.
- Updated dependencies [6377fde]
  - @duraxis/storage@0.2.1

## 0.2.0

### Minor Changes

- a4bed1c: Harden bounded production pilots with hierarchical resource admission, query and transaction deadlines, tracked pending I/O, bounded materialization, weighted caches, incremental listings and journal replay, and verified single-owner garbage collection.

  Breaking pre-1.0 changes: Core requires bounded-read adapter capabilities; resource limits now reject oversized work; destructive S3 GC fails closed; encrypted expiring v3 cursors replace signed database cursors. Restart pagination and provision stable encryption keys. Tenant context checks strengthen application isolation but do not authorize raw storage access.

  Add conservative commit reconciliation and bounded atomic idempotency receipts without callback retries. Preserve manifest CAS, physical persistence formats and migration checksum identities. See docs/production-hardening.md for defaults, deployment constraints, receipt retention and remaining index/FK accounting limitations.

### Patch Changes

- Updated dependencies [a4bed1c]
  - @duraxis/storage@0.2.0

## 0.1.3

### Patch Changes

- 8c357b5: fix: padronize the published versions
- 8c357b5: fix: padronize the published versions
- Updated dependencies [8c357b5]
- Updated dependencies [8c357b5]
  - @duraxis/storage@0.1.2

## 0.1.2

### Patch Changes

- e6facc7: fix: padronize the published versions
- Updated dependencies [e6facc7]
  - @duraxis/storage@0.1.1

## 0.1.1

### Patch Changes

- bc8f6ea: Republish S3 storage driver to restore npm package availability

## 0.1.0

### Minor Changes

- 8aa0c51: Add the S3 storage driver with an internally managed AWS SDK dependency, plain configuration, conditional manifest publication, nonce-protected object generations, tombstone CAS deletion, paginated metadata listing, safe mutation retry handling and coordinated shutdown. Include storage conformance, real core/ORM/Nest regression tests and opt-in live S3 integration tests.

## 0.1.0

Initial S3 driver with conditional writes, isolated namespaces and managed AWS SDK lifecycle.
