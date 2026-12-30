<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# @duraxis/migrations

Entries below preserve historical release notes, including initial-publication assessments. Current maturity and maintenance are governed by the [stability contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/stability.md) and [release policy](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/contributing/release-policy.md).

## 1.0.9

### Patch Changes

- Updated dependencies [e130101]
  - @duraxis/core@1.6.0

## 1.0.8

### Patch Changes

- Updated dependencies [6d76457]
  - @duraxis/core@1.5.0

## 1.0.7

### Patch Changes

- Updated dependencies [6124bab]
  - @duraxis/core@1.4.0

## 1.0.6

### Patch Changes

- Updated dependencies [23063a7]
  - @duraxis/core@1.3.0

## 1.0.5

### Patch Changes

- Updated dependencies [c61f99e]
  - @duraxis/core@1.2.0

## 1.0.4

### Patch Changes

- Updated dependencies [2dbd87e]
  - @duraxis/core@1.1.3

## 1.0.3

### Patch Changes

- Updated dependencies [4bf4a92]
  - @duraxis/core@1.1.2

## 1.0.2

### Patch Changes

- Updated dependencies [eb8ec08]
  - @duraxis/core@1.1.1

## 1.0.1

### Patch Changes

- Updated dependencies [a5b7086]
  - @duraxis/core@1.1.0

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
  - @duraxis/core@1.0.0

## 0.5.4

### Patch Changes

- Updated dependencies [c1cdd2b]
  - @duraxis/core@0.11.0

## 0.5.3

### Patch Changes

- Updated dependencies [235cbeb]
  - @duraxis/core@0.10.1

## 0.5.2

### Patch Changes

- Updated dependencies [c671c64]
  - @duraxis/core@0.10.0

## 0.5.1

### Patch Changes

- Updated dependencies [c671c64]
  - @duraxis/core@0.9.0

## 0.5.0

### Minor Changes

- 0887253: Add native JSON columns with validated, independent literal defaults and centralized Unicode string and numeric constraints. Preserve JSON arrays through schema normalization and persistence, reject JSON keys/indexes/scalar query operations, and classify constraint evolution with atomic streaming validation of existing data.

### Patch Changes

- Updated dependencies [0887253]
  - @duraxis/core@0.8.0

## 0.4.2

### Patch Changes

- Updated dependencies [6c709d2]
  - @duraxis/core@0.7.0

## 0.4.1

### Patch Changes

- Updated dependencies [9515d29]
  - @duraxis/core@0.6.1

## 0.4.0

### Minor Changes

- 4904b00: - Implemented PrimaryKeyCodec for encoding, decoding, and normalizing primary key values.
  - Introduced generation rules for document values, including support for UUID v7 and incremental strategies.
  - Added tests for generated values and schema evolution to ensure correctness of new features.
  - Created decorators for primary and generated columns in ORM to streamline entity definitions.
  - Enhanced validation for generation rules to prevent invalid configurations.

### Patch Changes

- Updated dependencies [4904b00]
  - @duraxis/core@0.6.0

## 0.3.1

### Patch Changes

- 6377fde: Add framework-independent configuration and owned database/ORM factories, bounded decorated-entity discovery, and shared NestJS/CLI schema resolution. Initialize projects with one source-root configuration and direct AST-guided AppModule integration. Support static inspection/mutation, centralized named connections, registry-free generators and source/compiled deployments without runtime CLI dependencies. Use shared typed configuration across runtime and CLI, standard Nest feature modules, and authenticated encrypted cursors. Document storage, migration, discovery and lifecycle contracts.
- Updated dependencies [6377fde]
  - @duraxis/core@0.5.0

## 0.3.0

### Minor Changes

- a4bed1c: Harden bounded production pilots with hierarchical resource admission, query and transaction deadlines, tracked pending I/O, bounded materialization, weighted caches, incremental listings and journal replay, and verified single-owner garbage collection.

  Breaking pre-1.0 changes: Core requires bounded-read adapter capabilities; resource limits now reject oversized work; destructive S3 GC fails closed; encrypted expiring v3 cursors replace signed database cursors. Restart pagination and provision stable encryption keys. Tenant context checks strengthen application isolation but do not authorize raw storage access.

  Add conservative commit reconciliation and bounded atomic idempotency receipts without callback retries. Preserve manifest CAS, physical persistence formats and migration checksum identities. See docs/production-hardening.md for defaults, deployment constraints, receipt retention and remaining index/FK accounting limitations.

### Patch Changes

- Updated dependencies [a4bed1c]
  - @duraxis/core@0.4.0

## 0.2.0

### Minor Changes

- eb56e40: Add transactional collection alteration/removal, final-schema validation, schema-aware index rebuilding, and protected subsystem metadata. Add standalone ORM schema export and opt-in strict managed validation. Introduce the migration runtime and CLI with snapshots, schema comparison, atomic history, conservative rollback, baseline adoption, and recovery-aware publication. Document deployment sequencing and transaction memory limits.

### Patch Changes

- Updated dependencies [eb56e40]
  - @duraxis/core@0.3.0

## 0.1.0

Initial migration tooling.
