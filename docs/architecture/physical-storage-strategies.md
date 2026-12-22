<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Physical storage strategies

**Status:** CPSE remains the default. Supported APSE fixed/manual built-in
compositions are stable; automatic maintenance and custom codecs/drivers remain
experimental. Both engines accept an injected physical codec; contracts are
recorded in [APSE architecture](apse/README.md).

**Scope:** Internal Core refactoring; stable V1 persistence compatibility  
**Physical engines:** Classic (CPSE) and Adaptive (APSE)

## Context

Duraxis currently persists application records as JSON or optional segmented records, B+Tree pages as JSON containing encoded keys and values, and control, catalog, commit and recovery metadata using their respective stable representations.

These physical representations are currently distributed across the Core. Record encoding is coupled to commit preparation, selective materialization knows the segmented record representation, B+Tree sizing depends on the existing page codec, and reference validation contains format-specific rules. Administrative and recovery paths also consume persisted representations.

This coupling makes it difficult to evolve physical storage independently of transaction processing, query execution, schema management and storage drivers.

The runtime composes an engine and a physical codec independently. CPSE remains
the stable default. APSE fixed/manual built-in compositions are opt-in and stable;
see [APSE qualification](apse/qualification.md).

## Goals

- Separate logical database operations from physical representation and physical page policy.
- Encapsulate the existing stable persistence behavior behind internal, composable contracts.
- Keep CPSE as the default physical engine.
- Let either physical engine use the JSON, Segmented or Binary codec.
- Preserve existing public APIs, defaults, stable persisted bytes, storage identities and operational guarantees.
- Ensure that foreground, background and administrative operations resolve the same physical strategy.
- Establish reusable compatibility and conformance tests for future implementations.
- Allow future physical strategies to be developed independently without duplicating the logical database engine.

## Non-goals

This refactoring does not introduce:

- New physical engines or unrelated changes to the logical engine.
- New binary record, page, reference or metadata formats.
- Entity physical manifests, adaptive fanout, new compression or physical cost models.
- Changes to query optimizer objectives, defaults or existing cost estimates.
- New binary format versions or changes to stable CPSE default bytes. Non-default codec identity metadata is used to reject incompatible compositions.
- Automatic conversion, physical migration commands, index rebuilds or data rewrites.
- Changes to storage driver envelopes, journal formats, ownership or conditional operation semantics.
- Destructive S3 garbage collection or distributed coordination capabilities.
- New persisted format versions or a public storage-engine plugin API.
- Removal or deprecation of JSON or segmented records.

Existing behavior remains authoritative wherever this document does not specify an internal architectural boundary.

## Architecture decision

Separate the logical engine, physical strategy and storage driver into three layers.

```mermaid
flowchart TD
    A[ORM / NestJS / CLI / Core API] --> B[Logical Database Engine]
    B --> C[PhysicalStorageFactory]
    C --> D[PhysicalCodecConstructor]
    D --> E[PhysicalCodec instance]
    C --> F[CPSE or APSE]
    E --> F
    F --> G[StorageDriver]
```

The diagram represents architectural dependencies, not an obligation for codecs to perform I/O directly. Pure codecs operate on bytes and values; shared stores, transaction coordinators and execution contexts perform storage operations through the appropriate scoped driver.

| Layer                   | Owns                                                                                                                | Does not own                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Logical database engine | Schema semantics, normalization, constraints, query execution, transactions, publication and recovery orchestration | Codec-specific byte layouts                      |
| Physical storage engine | Data organization, B+Trees, page policy, storage keys, references, layout lifecycle and driver communication        | Serialization rules or format-specific parsing   |
| Physical codec          | Record/page/metadata/reference representation, encoding, decoding, validation, sizing and declared operations       | Storage access, transactions or B+Tree structure |
| Storage driver          | Byte persistence, bounded reads, native ranges, conditional operations, durability and driver-specific ownership    | Record schemas, query semantics, B+Tree ordering |

The query optimizer remains separate from the physical strategy. Existing rule-based, cost-based and shadow execution behavior is preserved. CPSE does not acquire adaptive physical behavior as a side effect of this refactoring.

## Classic Physical Storage Engine

CPSE uses the selected codec for records, pages, metadata and references. Its
default composition remains JSON; `recordFormat: "segmented"` selects the
Segmented codec for compatibility. Binary is available as an explicit codec.

| Concern                   | CPSE behavior                                                                       |
| ------------------------- | ----------------------------------------------------------------------------------- |
| Application records       | Injected JSON, Segmented or Binary record codec                                     |
| B+Tree pages              | Injected page codec; default JSON V1 bytes remain stable                            |
| Page policy               | CPSE limits and split behavior, measured by the injected page codec                 |
| Physical references       | CPSE namespace and object lifecycle; codec handles optional representation metadata |
| Metadata                  | CPSE validation and transaction lifecycle with codec-owned serialization            |
| Selective materialization | Codec read plan plus driver range capability and authenticated ranges               |
| Statistics                | Existing collection and index statistics, lifecycle and cost estimates              |

CPSE retains its stable JSON record, JSON page and metadata bytes by default.
Segmented records remain an opt-in writer format and existing JSON/Segmented
records remain readable. Selecting a different codec is explicit and does not
rewrite an existing database.

The internal name `classic-v1` identifies the implementation in code and diagnostics only. It does not introduce a new persisted format identity or change any existing identity.

CPSE is a composition of the current implementations. It must not contain a second copy of the existing database algorithms or codecs.

## Codec contract and composition

The factory is the only place that resolves default codecs. It accepts a codec
constructor, instantiates one codec for the database runtime, and injects that
same instance into the selected engine and all derived index strategies.

```typescript
interface PhysicalStorageStrategy {
  readonly codec: PhysicalCodec;
  readonly id: string;
  readonly records: RecordStorageStrategy;
  readonly indexes: IndexStorageStrategy;
  readonly metadata: MetadataStorageStrategy;
  readonly references: PhysicalReferenceStrategy;
}

interface PhysicalCodec {
  readonly id: string;
  /** Stable identity for the persisted representation and its readers. */
  readonly formatIdentity: string;
  readonly records: RecordCodec;
  readonly pages: IndexPageCodec;
  readonly metadata: MetadataCodec;
  readonly references: ReferenceCodec;
  readonly layouts?: LayoutCodec;
}

type PhysicalCodecConstructor = new () => PhysicalCodec;
```

The `@duraxis/core/codecs` and `@duraxis/core/physical-storage` package
subpaths expose codec constructors and the composition factory. The supported
built-in compositions are CPSE or APSE with each of JSON, Segmented and Binary.
Adding a codec does not require editing either engine. CPSE and APSE defaults
are selected only in the composition factory.

### Record storage

Record storage owns placement, storage requests and reference lifecycle. The
codec owns encoding, complete decoding, representation validation and the
optional range read plan.

The record adapter preserves normalized record and staged transaction
representations. It calls the injected record codec and passes the representation
descriptor and read plan through without interpreting codec bytes.

```typescript
interface RecordStorageStrategy {
  planWrite(bytes: Uint8Array, document: boolean): RecordWritePlan;
  planRead(reference: string, documentLimit: number, storageLimit: number): RecordReadPlan;
  decode(bytes: Uint8Array, maxBytes?: number): DocumentRecord;
  verifyReference(reference: string, bytes: Uint8Array): void;
}
```

Write plans preserve record-versus-metadata classification, encoding reservations,
retry cache identity and reference creation. Read plans carry full-read bounds,
codec capabilities and an optional projection plan. Execution consumes absolute
authenticated ranges without interpreting their directory or field values. A
read plan is resolved once and reused for full and selective materialization.

Selective materialization consumes the record read plan and codec capabilities.
It uses storage ranges only when both the record representation and driver
support them. Unsupported range reads fall back to complete retrieval and
decoding. Integrity or authentication errors remain errors and never trigger
fallback.

CPSE must preserve:

- The default JSON writer and optional segmented writer.
- Detection and decoding of existing JSON and segmented records regardless of configured writer format.
- `DXREC002`, the existing directory layout, field ordering, digests and reference grammar.
- Logical document limits, missing/null semantics, normalization and corruption rejection.
- Current fallback behavior when selective reads are unavailable or uneconomical.
- Existing `convertRecords()` behavior and continuation semantics.

### Index storage

Separate the persisted page codec from B+Tree algorithms and physical page limits.

```typescript
interface IndexPageCodec {
  encode(node: BPlusTreeNode): Uint8Array;
  decode(bytes: Uint8Array): BPlusTreeNode;
  measure(node: BPlusTreeNode): number;
}

interface IndexPagePolicy {
  readonly maxKeys: number;
  readonly maxNodeBytes: number;
}

interface IndexStorageStrategy {
  readonly pages: IndexPageCodec;
  resolvePagePolicy(options?: BPlusTreeOptions): IndexPagePolicy;
}
```

The shared B+Tree logical node model, scalar ordering, composite-key encoding and
range semantics remain unchanged. A codec can provide a physical page encoding
and optional key/value operations; the tree algorithms receive those operations
through the injected page strategy.

The CPSE page codec delegates to the existing stable codec. Its `measure()` returns the same size as the current `nodeSize()` implementation for a valid node and preserves existing validation and size-limit behavior. A future allocation-free measurement implementation is not required.

The current default page policy remains 32 maximum keys and 64 KiB maximum node bytes, with existing explicit overrides and codec hard limits preserved. The codec/read limit and configurable page-size upper bound remain 1 MiB; the 64 KiB default must never be used as that hard limit. These are current defaults, not new universal strategy invariants. Batch trees must inherit the same resolved codec and policy as their parent tree.

Node stores retain reference validation, whole-page digest verification, conditional writes and resource-aware access. Caches, staged nodes, sizing, split and merge decisions must use the same representation contract; no path may assume JSON by bypassing that contract.

### Metadata storage

Metadata bytes are encoded and decoded through the injected metadata codec. The
storage adapters retain semantic validation, namespace binding, identity checks
and publication rules; they pass semantic metadata kinds to the codec rather
than selecting magic bytes themselves.

```typescript
interface MetadataCodec<T, Context> {
  encode(value: T, context: Context): Uint8Array;
  decode(bytes: Uint8Array, context: Context): T;
}
```

The codec component implements the byte representation for its supported
families. An engine can validate and bind the resulting logical value without
performing byte-level format interpretation.

Audit the atomic control head, data manifest and embedded catalog, commit records, lock and lease records, outcome evidence, statistics catalog and other Core-owned persisted values. Schema snapshots and migration history must also be reviewed at their actual package boundaries. Do not introduce circular package dependencies to bring them into Core.

Existing contextual validation, canonicalization, checksums, version checks and binding to namespace or transaction identity must be preserved. The strategy does not decide when or how a control head is published, when locks expire or how commit outcomes are reconciled.

Driver-owned envelopes, ownership records, disk journals and recovery guards remain the responsibility of their drivers. Cursor encryption and public interchange formats are separate contracts, not targets of this storage refactoring.

### Physical references

Separate representation-specific reference creation and inspection from shared namespace and integrity enforcement.

Engines own namespace paths, object identity, storage key generation and
reference lifecycle. Codec reference operations serialize references and may
attach representation metadata. CPSE retains its existing paths, UUIDs, hash
encodings and extended Segmented reference components.

Reference handling must continue to reject foreign namespaces, invalid identities and malformed references. Digests must remain bound to the actual persisted bytes. A codec or strategy must not be able to bypass validation, reinterpret a foreign key or authorize deletion merely by recognizing a reference.

Where shared validation is retained outside the strategy, keep a single authoritative implementation rather than duplicating regular expressions and security checks in multiple adapters.

## Strategy selection and lifetime

Resolve both the engine and codec once for each database runtime through
`physical/composition/physical-storage-factory.ts`. The factory accepts a
`PhysicalCodecConstructor`, constructs one codec instance and injects it into
the selected engine. Derived roots and index strategies retain the same
instance. `DuraxisDatabaseOptions.physicalCodec` accepts a built-in identifier
or a custom constructor, and the `@duraxis/core/physical-storage` factory also
accepts a constructor directly.

```typescript
const context = createPhysicalStorage(options, BinaryCodec);
const database = new DuraxisDatabase({ storage, physicalCodec: "segmented" });
const custom = new DuraxisDatabase({ storage, physicalCodec: MyCodec });
```

Defaults are resolved at this composition root: CPSE uses JSON (or Segmented
when `recordFormat: "segmented"` is specified); APSE uses Binary. The built-in
identifiers are `"json"`, `"segmented"` and `"binary"`. Passing a constructor
selects that implementation independently of the engine. `recordFormat` remains
a CPSE compatibility option and cannot be combined with `physicalCodec`.
Serial configuration accepts the built-in identifiers; custom constructors are
provided directly by TypeScript configuration and are never dynamically loaded
from strings.

The selected composition remains stable for the database lifetime and is
propagated through transaction-scoped and resource-scoped stores. Independent
database instances do not share a mutable codec registry or singleton.

### Persistence compatibility

The CPSE JSON/Segmented default composition continues to use existing stable
identities and bytes. Non-default CPSE compositions persist their format identity
in metadata. APSE admission checks the persisted codec identity before record
interpretation. New APSE manifests carry this optional identity while retaining
the DBH1 envelope; existing Binary V1 databases without it remain readable by
BinaryCodec. Opening a database with another codec does not implicitly convert
it; incompatible compositions fail closed.

Old supported CPSE databases and existing APSE Binary V1 databases open without
a conversion step. Compatibility with older runtimes is governed by the
existing package compatibility contract; custom codec identities are additive
metadata and require a runtime that understands this codec configuration.

New namespaces publish a codec-independent `composition` marker under the
namespace before publishing the first manifest. Its canonical identity names the
physical engine and the codec's persisted `formatIdentity`, not a JavaScript
class name. Admission checks this marker before dispatching metadata decoding or
writing database objects. Matching normal opens can resume a marker-only
initialization; incompatible compositions fail before mutation. Markerless
reopen is supported for existing CPSE JSON/Segmented (including mixed historical
records) and APSE Binary V1 namespaces, subject to their existing format checks.
Other markerless experimental compositions are rejected rather than inferred.

Offline recovery is read-only. It verifies an inspected manifest snapshot and
reports a conflict if that manifest disappears or changes during verification.
It never creates a marker or manifest, including for a marker-only namespace.

The conformance matrix covers 24 engine/codec/driver combinations: CPSE and
APSE with JSON, Segmented, Binary and a distinguishable custom codec on Memory,
Disk and S3 SDK test transport. The S3 cases use a fake SDK transport. They are
test-transport evidence, not live AWS performance or operational qualification.

This requirement does not expand the existing compatibility contract for segmented records, beta formats, runtime downgrade, cursors or ownership transitions. Existing unsupported configurations remain unsupported.

Layout-dependent codecs resolve and persist layouts through the engine's layout
lifecycle component. Codecs without a layout component use self-describing
records and do not create artificial layouts.

## Integration points

The implementation is organized by representation and engine responsibilities:

| Component                                          | Current responsibility                                                              |
| -------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `physical/contracts/physical-codec.ts`             | Typed record, page, metadata, reference and layout codec operations and descriptors |
| `physical/codecs/json/`                            | JSON record, page and metadata/reference implementations                            |
| `physical/codecs/segmented/`                       | Segmented records, authenticated range plans and reference metadata                 |
| `physical/codecs/binary/`                          | DBM1/DBF1/DBP1 serialization, authenticated record projections and layouts          |
| `physical/strategies/classic/`                     | CPSE storage keys, record placement, metadata lifecycle and existing page policies  |
| `physical/strategies/adaptive/`                    | APSE layout lifecycle, adaptive page/index organization and transaction metadata    |
| `physical/composition/physical-storage-factory.ts` | Built-in defaults, constructor instantiation and engine/codec injection             |
| `query/context/record-materializer.ts`             | Capability and driver-aware full or selective read execution                        |

## Source organization

Public API helpers preserve their existing behavior through minimal boundary normalization. Runtime paths receive an explicit immutable context; shared schema and metadata models remain in domain modules.

```text
packages/core/src/physical/
  contracts/                  # Engine-independent codec and physical contracts
  codecs/{json,segmented,binary}/ # Serialization, validation, sizing and capabilities
  strategies/{classic,adaptive}/ # Storage organization and lifecycle
  composition/                # Codec construction and engine injection
```

Concrete codecs import shared codec contracts and format helpers; they do not
import concrete engines. Concrete engines receive a codec instance and do not
select codec classes. `StorageKeyManager` remains a legacy adapter for existing
public APIs.

`catalog/collection-schema-model.ts`, `commit/metadata-models.ts` and B+Tree node models contain shared domain contracts. Public exports remain compatible. Shared schema utilities do not import the public decoder or composition code.

Dependency direction must remain acyclic: shared domain types and narrow contracts are consumed by the logical engine and implementations; concrete strategy construction occurs at the composition root. Shared domain modules must not import a concrete CPSE implementation to resolve their own dependencies.

Standalone public constructors continue to normalize existing key-manager
inputs at `physical/public-boundary.ts`. Runtime paths pass the selected codec
and strategy explicitly. Public contracts remain compatible.

## Current implementation

The codec/engine boundary is integrated in the runtime. Future changes should
extend the typed capability contract only when a concrete codec operation
requires it.

The parameterized conformance suites exercise CPSE/APSE crossed with JSON,
Segmented, Binary and a distinguishable custom codec on Memory, Disk and the S3 SDK test transport.
Compatibility fixtures continue to pin CPSE JSON, Segmented and B+Tree bytes.

## Compatibility and conformance tests

### Golden fixtures

Generate fixtures from a pinned pre-refactoring commit or released runtime. Keep provenance (commit, package version and configuration) alongside each fixture.

Cover JSON records, segmented records and their extended references, leaf and internal B+Tree pages, manifests, control heads, commits and affected lock, lease, outcome and statistics representations.

Assert exact byte equality for deterministic inputs. Where UUIDs, nonces, clocks or other inputs vary, control them in test fixtures where practical or verify the unchanged representation and integrity invariants. Do not assert equality of independent random outputs.

Validate both encoding and decoding. A round trip produced entirely by the refactored runtime is insufficient evidence of compatibility.

### Cross-version databases

Use databases created by the pinned baseline on Disk and an S3 test backend, plus Memory for logical and codec conformance. Test old-to-new and new-to-old access within the existing supported compatibility matrix. Coordinate runtime shutdown and ownership according to the documented operating model; do not use simultaneous writers as an implicit compatibility test.

Include JSON-only and mixed JSON/segmented datasets, schema migrations, indexes, transactional updates, recovery and verification. Demonstrate that opening an existing database does not trigger new format writes, migration or rebuilding beyond pre-existing normal admission and recovery behavior.

### Shared behavior

A reusable internal conformance suite should exercise the strategy through the real database paths, rather than verifying only isolated codec methods.

| Area                      | Required coverage                                                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Records                   | Full reads, selective reads, null/missing values, nested JSON, malformed bytes and limit violations                                |
| Indexes                   | Point lookups, ordered and reverse scans, composite bounds, unique constraints, splits, merges, batch staging and page limits      |
| Transactions              | Atomic publication, rollback, conflict retries, prepared-object reuse and ambiguous commit reconciliation                          |
| Metadata                  | Checksums, strict shape/version validation, stale/foreign references and corruption rejection                                      |
| Recovery                  | Supported restart and recovery paths, lock/lease handling and outcome evidence                                                     |
| Resources                 | Bounded reads, allocation and traversal limits, cancellation and cleanup                                                           |
| Administrative operations | Schema migration, `convertRecords()`, verification, GC dry-run and existing destructive GC restrictions                            |
| Configuration             | Existing defaults, explicit JSON/segmented settings, multiple independent database instances and existing invalid-option rejection |

Use the same behavioral assertions for every supported engine/codec pair. Byte
equality is asserted only where a persisted format is required to remain
compatible; different codecs are compared by logical behavior.

### Performance qualification

Run comparable before/after workloads using the same runtime, configuration, data, driver and test conditions. Include serialization, page sizing, point queries, range scans, batch mutations and selective materialization.

Track latency distributions, throughput, allocations or working-memory usage, logical storage requests, measured physical bytes and retries where the instrumentation supports them. The extraction is not a performance feature: investigate material regressions before merging. Document benchmark methodology and any noise threshold before interpreting results. Do not present simulated or logical I/O as real S3 billing evidence.

Use the existing driver integration suites and clearly report any skipped or unavailable infrastructure checks. This ADR does not change the project's existing release qualification policy.

## Current qualification

All six built-in combinations have Memory create/write/query/update/rollback,
integrity and reopen conformance coverage. CPSE JSON and Segmented fixtures
remain pinned. APSE rejects reopening a catalog with a different codec identity.
The materializer distinguishes full reads from codec-provided selective range
plans and checks driver authenticated-range support separately.

Build, formatting, documentation, full serial tests and package-consumer checks
remain release validation gates; results are recorded in the implementation
report and [APSE qualification](apse/qualification.md).

## Consequences and future extension

The logical engine gains a stable internal boundary around physical representation without changing its existing persistence contract. There is additional composition and dependency propagation to maintain, so the abstraction should remain narrow and evidence-driven.

New codecs can implement the shared contracts and be supplied as a constructor.
New incompatible representations still require explicit identity checks and a
migration protocol. CPSE remains the default and its existing bytes and
compatibility guarantees are unchanged.

## Related documentation

- [Stable persistence formats](physical-formats.md)
- [Storage contract](storage-contract.md)
- [Bounded execution](bounded-execution.md)
- [Garbage collection](garbage-collection.md)
- [Leases and fencing](leases-fencing.md)
- [Compatibility](../reference/compatibility.md)
- [Stability and General Availability](../reference/stability.md)
- [Release policy](../contributing/release-policy.md)
