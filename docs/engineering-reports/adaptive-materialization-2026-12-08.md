<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Adaptive materialization qualification — 2026-12-08

Historical qualification note: the measurements below used the manifest V2 implementation.
Manifest versioning was subsequently consolidated into V1 as an incremental feature addition.
Namespace-wide admission and early older-runtime rejection no longer apply; see the current
[compatibility contract](../reference/compatibility.md). Historical measurements are unchanged.

## Delivered scope and release boundary

This delivery extends reference commit `ca04bb15130837347f3b39de36c3fab097f6d257` in the
local working tree. It implements authenticated physical field retrieval through the actual
write, query, transaction and native driver paths, with automatic complete/selective cost
comparison. Rule-Based access remains the default and a permanent fallback. Cost-based and
shadow strategies use the shared candidate construction and existing operators.

Core carries a **major** Changeset because explicit segmented-record admission introduces
manifest V2 and changes its public format type. Default JSON namespaces remain V1. Storage and
the three official drivers carry compatible minor Changesets for optional capabilities. ORM,
NestJS and shared/CLI configuration inherit database options without a new query API. ORM's
partial-entity persistence contract is verified with actual selective reads. No package version
was manually bumped, and nothing was committed, pushed, tagged, published or released.

The previous [rollout report](optimizer-rollout-2026-12-08.md) and
[raw rollout measurements](../../benchmarks/results/optimizer-rollout.json) remain historical
evidence. Current optimizer guides replace the obsolete rollout restrictions; unrelated S3
shared-engine experimental classifications and TypeScript decorator settings are unchanged.
The consumable experimental Changeset is superseded by `.changeset/storage-aware-adaptive-materialization.md`.

## Architecture and files

| Area               | Implementation and consumer impact                                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Record persistence | `catalog/segmented-record.ts`, collection codec, manifest, immutable reference manager and commit coordinator write/read one versioned segmented object per record.        |
| Retrieval          | `query/context/record-materializer.ts` and QueryContext select complete reads, verified field ranges or combined index/field values.                                       |
| Planning           | Shared service/CBO/compiler add confidence-adjusted minimum improvements, automatic official profiles, entity coverage, field requirements, JOIN costs and diagnostics.    |
| Statistics         | Collector, catalog, persistence and selectivity modules add random weighted samples, drift/age confidence, durable summaries and distribution denominators.                |
| Lifecycle          | Database, transactions and commit summaries notify only successful final mutations and coordinate bounded idle maintenance with shutdown.                                  |
| Storage contract   | Optional authenticated ranges, native profile hints, cache hints and physical byte counters preserve third-party complete-read compatibility.                              |
| Official drivers   | Memory copies selected bytes; Disk performs positioned no-follow reads; S3 validates one contiguous native Range GET per requested range.                                  |
| Wrappers           | OperationOwner, immutable snapshot cache and QueryContext preserve cancellation, admission and range capabilities without confusing partial and full buffers.              |
| Qualification      | New adaptive, segmented and statistics suites, native range fault tests, ORM persistence tests, differential tests, compatibility/recovery scripts and benchmark matrices. |
| Documentation      | Query optimization/projection, planner/storage/format architecture, compatibility, package READMEs, API reference and generated catalogs.                                  |

Public additions include `DuraxisDatabaseOptions.recordFormat`, optimizer statistics and
materialization policies, automatic/manual storage profiles, `minimumImprovement`, bounded
`analyze()` sampling options and metadata, `convertRecords()`, maintenance status, range storage
contracts, EXPLAIN alternatives/JOIN estimates and execution counters. Existing `select()`,
repository terminals, raw query and transaction APIs remain the application entry points.

## Integrity, compatibility and recovery

`DXREC002` identifies a 16-byte header, bounded sorted field directory and independent JSON
field payloads. Every descriptor binds field name, offset, length and SHA-256. The primary
B+Tree binds the immutable object's whole hash plus directory hash, directory size and record
size. Directory verification precedes trusting offsets. Selected field hashes, exact response
bounds and opaque versions are verified independently by Core and official adapters.
Complete reads retain whole-object and per-field verification. Coalesced gaps are never decoded.
Missing/null, nested JSON, date strings and scalar representations retain their document semantics.
A publication retry includes the target encoding in its preparation-cache identity, so a V1
writer rebasing over concurrent V2 admission re-encodes its record before publication.

Successful explicit admission publishes manifest V2; later writers retain V2 even when the
option is omitted. Existing JSON references coexist with segmented references. Storage envelopes,
control heads, B+Tree pages and commit records keep their independent V1 identities. Old Core is
blocked by its actual manifest decoder before publication, rather than by a mutable feature flag.
The [compatibility script](../../scripts/qualification/check-segmented-compatibility.mjs) builds the reference
commit's Core in an isolated temporary directory. Its
[result](../../benchmarks/results/segmented-compatibility.json) proves old-runtime V1 reads/writes,
V2 read/write rejection, **zero writes** during rejected operations, and new-runtime mixed-V2 reopen.

`convertRecords()` stages unchanged complete values through the existing administrative
transformation path. Each batch commits atomically, with normal dependencies, indexes and
transaction validation. Continuation follows primary-key order. Interrupting between batches
leaves a readable mixed snapshot. It does not run update defaults or regenerate timestamps.
Rollback to an old runtime requires a pre-admission backup or logical reconstruction into a
fresh JSON namespace; editing the manifest version is unsupported.

The [Disk recovery check](../../scripts/qualification/check-segmented-disk-recovery.mjs) covers compacted
journal replay, closed-directory backup/restore, mixed records, persisted statistics reuse,
resumed conversion, integrity verification, checkpoint, destructive GC under exclusive
maintenance, and default-writer V2 reopen. Its
[result](../../benchmarks/results/segmented-disk-recovery.json) records 3,335 physical bytes and
two native ranges for a restored projected record containing a 500 KB field, with five verified
objects and zero GC failures. This is a local filesystem qualification, not a power-loss claim.
S3 reconstruction retains the established offline/ownership contract; advisory statistics can
be omitted and rebuilt. No new shared-engine or destructive-S3-GC support is claimed.

Encoding, directory parsing and statistics serialization admit temporary working memory before
allocation. Queries use the authenticated record size for complete segmented-read reservations,
rather than reserving the maximum read bound for every batched record. Snapshot ownership,
pending I/O, cancellation, depth/byte bounds and resource accounting continue to apply.

## Statistics lifecycle

Successful prepared commit summaries advance known generations without extra record I/O.
Relevant puts/deletes widen count bounds and reduce confidence; unrelated collections retain
compatible estimates. Unknown remote/rebased history reduces confidence and removes exact-count
claims. Schema/index signature changes require refresh. Failed, rolled-back and pending writes
never update committed summaries. Statistics remain advisory and never authorize sparse coverage,
eliminate rows, bypass access policies or change transaction-visible data.

Sampling chooses random overlapping B+Tree branches and uniform entries within a selected leaf,
using inverse inclusion probabilities. It is sampling with replacement, not a biased first-N
prefix. Weighted counts are explicitly estimates. Confidence is an effective-sample heuristic,
not a statistical coverage probability. Completed samples can survive their own request/byte/time
budget; caller cancellation and integrity errors propagate. Full analysis remains all-or-fail
within its bounds. Large documents may require larger explicitly configured sampling memory.

Cost-based/shadow configurations queue missing/old/drifted summaries for bounded idle maintenance.
There is one automatic task globally and serialization per collection, bounded queues, admission,
rate limits, cancellation and shutdown draining. S3 retry attempt bounds are reserved before
analysis I/O; successful native reads report preceding retry requests/partial bytes explicitly. Busy applications keep deterministic fallback
and can schedule explicit analysis. Failed cache persistence is rate limited. EXPLAIN performs
no collection scan. Direct execution avoids statistics capture and diagnostic allocation.

`namespace/statistics/catalog-v1` stores a versioned checksummed advisory cache outside primary
roots/history. Schema signatures are hashed and scalar frequencies are omitted. Missing,
incompatible, corrupt or inadmissible caches degrade with observable status; record corruption
continues to fail. Persistence is amortized after analysis, never written for every ordinary
mutation. GC does not mistake the separate cache for an immutable record. It is dispensable
backup/reconstruction metadata.

The companion workload measurements sample a 64-record collection with a 128-read budget:
54 observations yielded an estimated count of 70, confidence 0.634 and `recordCountExact: false`.
Two analyses, including target statistics and persistence, consumed 201 combined reads and two
writes. Twenty later updates retained `statistics: available` and reduced confidence to 0.403.
The final two-analysis and mutation timings are below. These are whole-workload elapsed
measurements, not per-query latency guarantees. The count error remains visible.

| Driver     | Analysis/persistence ms | Analysis adapter bytes | Twenty mutations ms |
| ---------- | ----------------------: | ---------------------: | ------------------: |
| memory     |                  75.032 |              5,697,979 |             151.457 |
| disk       |                 279.278 |              5,797,852 |             509.342 |
| s3-fixture |                 163.744 |              5,697,979 |             164.657 |

## Query semantics and materialization

Field requirements distinguish user projection, predicate, ordering/cursor, JOIN key, group and
aggregate inputs per alias. Retrieval preserves those separate requirements even for self-joins;
a root needing two small fields does not inherit a target alias's large-field requirement.
Each collection supplies its own field-size hints. Query contexts retain only required names
and sizes, admit bounded analysis metadata before allocation, lazily allocate these maps and
release them on close. Differential tests verify independent alias payloads and target estimates.
Index-only entity projections prove both complete row representation
and all execution fields. Sparse optional fields and ambiguous UTF-8 index values retain document
validation. Entity indexes containing the primary column retain identity in `QueryRow.id`
without introducing a primary property into the stored-document projection. Combined root and relational JOIN-target retrieval reuse available index values.
Residual filtering, deterministic primary-key ties and cursor snapshot validation remain in the
execution pipeline. Pending puts/deletes retain existing overlay behavior.

Entity `QueryRow.bindings` and ORM graphs expose complete relationship targets under the existing
contract. Those targets deliberately remain complete. Qualified relational target projections can
use covering indexes or selective/combined reads. This preserves hydration rather than changing
the raw binding contract to manufacture byte savings. Differential tests include INNER/LEFT
joins, dates, Unicode, sparse/null/missing values, predicates, cursor ties, aggregates/DISTINCT,
combined retrieval, pending changes and mixed formats. A JOIN differential exposed inconsistent
typed date values in namespaced target output; the operator now matches the reference executor.

Mandatory indexed access constrains candidates rather than adding a cost penalty. Locking,
protected mutation selection and transaction-local schema changes retain deterministic baseline
access. Missing/low-confidence/incompatible statistics, planning budgets and unsupported operators
have explicit fallbacks. Corruption, cancellation, access violations and execution errors never
restart partially consumed queries. Unsupported range drivers use complete verified records.

Complete versus selective costs include dependent requests, envelope bytes, transfer, CPU/hash/
decode work, memory and optional explicit prices. A cached complete record wins before directory
work; verified directory reuse removes later metadata requests. Coalescing compares a gap with
another request. Exact immutable record sizes refine per-record decisions during execution.
EXPLAIN reports cold-directory estimates and per-alias requirements; actual counters report full/
projected/index-only/combined work, physical bytes, ranges, gaps, decoded fields, output rows and
estimated-versus-observed work. Unknown sizes are reported as adaptive decisions, not measurements.

## Physical measurements

The matrices run on Linux, Node v26.13.1, AMD Ryzen 5 4600G. They cover five payload sizes
(1 KiB through 2 MiB), eight selected-payload ratios (0.1% through 100%), contiguous/fragmented
fields, cold directories and warm repeated queries. All three drivers have 40 repetitions, 30 warmups per case and a 1,000-query initial warmup
for each retrieval mode. The final full matrices were rerun against the frozen implementation;
each records the Core bundle and benchmark SHA-256. Each driver matrix retains 240 cases
and 9,600 measured queries, in addition to cold observations and warmups. Earlier phases remain in
[pre-alias measurements](../../benchmarks/results/adaptive-pre-alias.json),
[pre-final measurements](../../benchmarks/results/adaptive-before-final.json) and the initial
artifacts. Separate simulation, pricing, CPU-profile and sustained small-record evidence was
captured before the final alias refinement; it qualifies those explicitly recorded phases.
A separate 200-repetition small-record run uses 60 warmups plus 1,000 initial queries. Every
sample is retained. OS caches and process scheduling remain uncontrolled. These are local
microbenchmarks, not service latency SLOs or real AWS measurements.

For a 1 MiB record and approximately 0.1% contiguous projection, warm query-context results are:

| Driver     | Complete p50 ms | Adaptive p50 ms | Complete physical bytes | Adaptive physical bytes | Byte reduction |
| ---------- | --------------: | --------------: | ----------------------: | ----------------------: | -------------: |
| memory     |           4.140 |           0.667 |               1,054,836 |                   6,861 |         99.35% |
| disk       |           9.745 |           2.624 |               1,055,802 |                   7,827 |         99.26% |
| s3-fixture |           5.664 |           0.798 |               1,055,140 |                   7,013 |         99.34% |

These counters include native record/page payloads and physical file/envelope reads, excluding
snapshot/control acquisition equally from QueryMetrics. The S3 fixture separately records all
transport GET commands and response bodies, including control work. HTTP/TLS header bytes are
not wire-measured. Cold successful selective reads add a directory request; warm directory hits
do not. Fragmented fields can require extra requests even when warm. At 100% selected payload,
a complete read is selected; an unknown cold record may first require directory discovery and
therefore pay one extra request. That cost is retained in cold metrics.

Small records and request-heavy profiles intentionally choose complete reads. The sustained
1 KiB Memory comparison records 0.686 ms adaptive versus 0.641 ms complete for the first narrow
case, with identical reads/bytes; other small cases overlap and reverse that ordering. Economic
decision work has a cost and is not advertised as a universal latency improvement. Initial
startup-sensitive results are preserved rather than silently replaced.

The uncalibrated S3 preset deliberately does not predict a local simulator's network. In an
explicit 2 ms/request, 10,000 bytes/ms simulation, it retained complete 100 KiB reads at 19.224 ms
while the warm selective control measured 8.730 ms. Supplying the recorded transport/CPU
coefficients changed adaptive retrieval to 8.977 ms and 6,003 physical bytes, versus complete
19.092 ms and 108,893 bytes. Both
[uncalibrated](../../benchmarks/results/adaptive-s3-simulated.json) and
[calibrated](../../benchmarks/results/adaptive-s3-simulated-calibrated.json) evidence remains.
Preset coefficients are relative defaults; deployment calibration and manual overrides matter.
No universal optimality or measured-millisecond interpretation is claimed for generic profiles.

The [illustrative pricing run](../../benchmarks/results/adaptive-illustrative-pricing.json)
uses explicitly supplied synthetic prices of $0.000001/request and $0.10/GB. They are arithmetic
inputs, not provider prices. It selects complete 1 KiB records and projected 1 MiB records.
CPU/latency and monetary objectives can legitimately choose different strategies. Actual billing
savings require the deployment's own prices and observed request scope. For the warm 1 MiB
narrow case, fixture transport records three GETs in both strategies: illustrative arithmetic
is $0.000003849 adaptive versus $0.0001086617 complete. These are not observed bills.

The format comparison stores the same four records as four immutable objects in both formats:
1,162,324 JSON bytes versus 1,163,540 segmented bytes, **1,216 additional bytes (0.105%)** across
that mixed-size sample. Per-record and total adapter write bytes remain in companion artifacts;
small scalar records have a much larger relative directory overhead. Segmenting does not create
an object per field. Additional immutable-reference bytes also increase index/commit write bytes.

## Evidence and operational limits

- [Full Memory matrix](../../benchmarks/results/adaptive-memory.json), [Disk](../../benchmarks/results/adaptive-disk.json), [SDK fixture](../../benchmarks/results/adaptive-s3-fixture.json).
- [Initial matrix measurements](../../benchmarks/results/adaptive-initial.json) and [sustained small-record comparison](../../benchmarks/results/adaptive-small-records-memory.json).
- [Primary lookup comparison](../../benchmarks/results/primary-qualification.json), preserving [first measurements](../../benchmarks/results/primary-initial.json) and [metrics-instrumented measurements](../../benchmarks/results/primary-with-metrics.json).
- [Aggregate/JOIN/cursor/concurrency/statistics/write workloads: Memory](../../benchmarks/results/optimizer-workloads-memory.json), [Disk](../../benchmarks/results/optimizer-workloads-disk.json), [SDK fixture](../../benchmarks/results/optimizer-workloads-s3-fixture.json).
- [Benchmark controls and reproduction](../../benchmarks/README.md), [compatibility](../reference/compatibility.md), [format contract](../architecture/physical-formats.md), [public configuration](../queries/optimization.md).

The [CPU sampling summary](../../benchmarks/results/primary-cpu-profile.json) separates inspector
boundaries from warmed query samples. Hash updates, document JSON decode/serialization, storage
copying and resource accounting consume measurable work; candidate costing is absent from direct
execution. GC and order sensitivity remain visible. These profiles do not establish a unique
cause for the historical one-warmup doubling.

The primary comparison builds the actual reference implementation and runs three rounds with
alternating strategy/implementation order, 800 warmups and 400 observations per case. It uses
identical current Memory storage. Latency samples omit metrics callbacks in both implementations;
planning observations are gathered separately because the reference ignored ordinary entity
query callbacks. All cases retain four reads and 106,533 adapter bytes/query. The original
one-warmup doubling is not reproduced; startup/GC/order sensitivity remains visible in retained
samples. Direct paths bypass candidate enumeration and statistics/diagnostic work. A plan cache
has no demonstrated benefit for those bypassed paths and is not introduced speculatively.

Across those three rounds, medians of per-round p50 latency are 0.649 ms reference RBP,
0.718 ms reference CBO, 0.668 ms current RBP and 0.714 ms current CBO. These small differences
vary with execution order and retained GC outliers; they do not support a universal speedup.
The raw per-round distributions and the earlier instrumented/profile phases remain available.

Strict projection, nested binary extraction, new JOIN algorithms/reordering, distributed query
execution and new storage topology guarantees are outside this delivery. No live AWS credentials
or provider environment were used. Query/resource counters are estimates of retained work and
not hard process RSS ceilings. Automatic maintenance runs at idle points and may be deferred by
sustained activity; explicit maintenance remains available. Upgrade all runtimes and administrative
tools before V2 admission. Physical projection is stable within these declared contracts and
does not promise lower latency, fewer requests or lower bills for every projected query.

## Verification record

Baseline: **899 passed, 46 skipped**. The final frozen implementation passes **935 tests,
46 skipped**, in 90 passing test files and one skipped file. Existing skip coverage is unchanged.
The additional cases cover native range faults/retries, full/projected economics, cached complete
preference, monetary inputs, index-only identity/Unicode/date/sparse semantics, combined root and
JOIN-target retrieval, cursor ties, pending data, old snapshots, concurrent format admission,
external-plan proof/policy checks, independent self-join aliases and target size hints,
V1/V2 conversion/reopen, statistics lifecycle and ORM saves.
Seeded differential verification also runs against both JSON and segmented persistence.

Executed successfully:

- `pnpm build` and `pnpm typecheck:only`.
- `pnpm test:run`: 935 passed, 46 skipped.
- `pnpm docs:api`: 416 public exports across nine packages, followed by API/catalog generation.
- `pnpm validate:docs`: paths/anchors, 181 metadata records, 24 baseline capabilities, API fingerprints and 12 documentation-validator tests.
- `pnpm validate:docs:examples`: ten executable examples and 12 README blocks typechecked; all ten examples ran, including long-running NestJS HTTP startup and packed CLI behavior.
- `pnpm pack:check:built`: nine tarballs inspected and external ESM/CommonJS/TypeScript, shared configuration, Core/ORM persistence, NestJS ownership/shutdown and CLI/migration lifecycle checks passed without publication.
- `pnpm validate:manifests`, `pnpm validate:artifacts` and `pnpm changeset:status`.
- Actual reference-runtime compatibility and disposable Disk backup/recovery scripts.
- `pnpm format:check` and `git diff --check`.

Changeset resolution is Core **major**, Storage and all three official drivers **minor**, and
CLI/Migrations/NestJS/ORM **patch** dependency updates. No existing semantic correctness assertion
was removed or skipped. Assertions describing intentionally retired fallback behavior changed
alongside result checks. Historical rollout files are unchanged. Final benchmark artifacts,
formatting and catalog fingerprints are reconciled with the frozen implementation.
No known blocker remains for the declared supported release scope. Strict projection and
new S3 topology guarantees are excluded as described above; they are not exposed as available
features. Stable release metadata is prepared, with publication left to the normal release process.

## Changed file inventory

Paths are relative to the repository root. Raw measurements are listed in the evidence section
and retained under `benchmarks/results/`; generated API, inventory and website catalogs are
included below. The former experimental Changeset is the sole removed file.

<details>
<summary>Created and modified files</summary>

Created:

- `.changeset/storage-aware-adaptive-materialization.md`
- `benchmarks/adaptive-materialization.mjs`
- `benchmarks/optimizer-workloads.mjs`
- `docs/engineering-reports/adaptive-materialization-2026-12-08.md`
- `packages/core/src/__test__/query/adaptive-materialization.spec.ts`
- `packages/core/src/__test__/physical/migration/segmented-qualification.spec.ts`
- `packages/core/src/__test__/query/statistics-lifecycle.spec.ts`
- `packages/core/src/catalog/segmented-record.ts`
- `packages/core/src/query/context/record-materializer.ts`
- `packages/core/src/query/planner/entity-coverage.ts`
- `packages/core/src/query/planner/field-requirements.ts`
- `packages/core/src/query/planner/join-cost.ts`
- `packages/core/src/query/planner/materialization-cost.ts`
- `packages/core/src/query/planner/materialization-estimate.ts`
- `packages/core/src/query/statistics/statistics-persistence.ts`
- `packages/storage-disk/src/__test__/driver/authenticated-ranges.spec.ts`
- `packages/storage-memory/src/__test__/authenticated-ranges.spec.ts`
- `packages/storage-s3/src/__test__/driver/authenticated-ranges.spec.ts`
- `packages/storage/src/utils/storage-range.ts`
- `scripts/qualification/check-segmented-compatibility.mjs`
- `scripts/qualification/check-segmented-disk-recovery.mjs`

Modified:

- `README.md`
- `benchmarks/README.md`
- `benchmarks/optimizer.mjs`
- `docs/architecture/physical-formats.md`
- `docs/architecture/query-planner.md`
- `docs/architecture/storage-contract.md`
- `docs/engineering-reports/README.md`
- `docs/performance/benchmark-inventory.json`
- `docs/queries/optimization.md`
- `docs/queries/projections.md`
- `docs/reference/compatibility.md`
- `docs/reference/core-api.md`
- `docs/reference/storage-api.md`
- `docs/reference/storage-disk-api.md`
- `docs/reference/storage-memory-api.md`
- `docs/reference/storage-s3-api.md`
- `packages/core/README.md`
- `packages/core/src/__test__/query/cost-based-planner.spec.ts`
- `packages/core/src/catalog/collection-schema.ts`
- `packages/core/src/commit/commit-coordinator.ts`
- `packages/core/src/commit/manifest.ts`
- `packages/core/src/database/duraxis-database.ts`
- `packages/core/src/indexes/bptree/bptree.ts`
- `packages/core/src/query/context/query-context.ts`
- `packages/core/src/query/executor/operators/batched-index-join.ts`
- `packages/core/src/query/executor/operators/index-only.ts`
- `packages/core/src/query/executor/query-executor.ts`
- `packages/core/src/query/planner/cost-based-planner.ts`
- `packages/core/src/query/planner/cost-model.ts`
- `packages/core/src/query/planner/optimizer-options.ts`
- `packages/core/src/query/planner/plan-compiler.ts`
- `packages/core/src/query/planner/query-planner.ts`
- `packages/core/src/query/planner/query-planning-service.ts`
- `packages/core/src/query/statistics/selectivity-estimator.ts`
- `packages/core/src/query/statistics/statistics-catalog.ts`
- `packages/core/src/query/statistics/statistics-collector.ts`
- `packages/core/src/query/statistics/statistics.types.ts`
- `packages/core/src/resources/operation-owner.ts`
- `packages/core/src/security/storage-key-manager.ts`
- `packages/core/src/snapshots/snapshot-reader.ts`
- `packages/core/src/transactions/transaction.ts`
- `packages/orm/README.md`
- `packages/orm/src/__test__/generated-persistence.spec.ts`
- `packages/storage-disk/README.md`
- `packages/storage-disk/src/async-disk-storage.driver.ts`
- `packages/storage-disk/src/disk-format.ts`
- `packages/storage-memory/README.md`
- `packages/storage-memory/src/memory-storage.driver.ts`
- `packages/storage-s3/README.md`
- `packages/storage-s3/src/__test__/driver/fake-s3.transport.ts`
- `packages/storage-s3/src/s3-storage.driver.ts`
- `packages/storage/README.md`
- `packages/storage/src/contracts/storage-driver.interface.ts`
- `packages/storage/src/index.ts`
- `packages/storage/src/types/storage-object.ts`
- `website-context/api-catalog.json`
- `website-context/architecture-page.md`
- `website-context/content-manifest.json`
- `website-context/document-metadata.json`

Removed:

- `.changeset/experimental-storage-aware-optimizer.md`

</details>
