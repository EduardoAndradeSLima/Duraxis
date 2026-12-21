<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Experimental optimizer rollout — 2026-12-08

This delivery implements an opt-in storage-aware CBO over existing physical operators. It does
**not** complete the requested adaptive physical materialization initiative. The Rule-Based
planner remains the default. Physical field reads, authenticated segmented records, selective
Disk/S3 reads and strict physical projection remain outstanding engineering work.

## Architecture discovery and implementation order

The repository was clean before implementation. There were no applicable `AGENTS.md` files.
Contribution, testing, release, package-boundary, execution, transaction, resource, coverage,
format, recovery and GC documentation were inspected alongside the implementation.

| Area                                      | Finding and resulting implementation decision                                                                                                                                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Planner, enumerator, validators, compiler | Reuse logical validation and complete Rule-Based pipeline construction for every additional candidate. Retain compiler checks and exact supplied aggregate-plan compatibility checks.                                                      |
| Database and transactions                 | Normal queries, pages, aggregates and explain previously constructed planners independently. Introduce one database-owned planning service shared through transaction runtime hooks.                                                       |
| Mutation executor and protected queries   | Selection affects ownership, dependencies and bounded `require-index` admission. Preserve existing Rule-Based selection rather than changing those guarantees.                                                                             |
| Snapshot reader                           | `ManifestSnapshotReader` performs point reads, without a separate planning entry point. Database-created read transactions inherit the shared service.                                                                                     |
| Query context and resources               | Context captures catalog/writes, owns node caches, cancellation and iterator admission. Charge exploration and statistics to existing working-byte scopes. Runtime resource checks remain authoritative.                                   |
| Existing operators                        | Primary/secondary access, set union/intersection execution, index-only relational scans, late materialization, joins, hash/streaming aggregation, DISTINCT, boundary MIN/MAX and Top-K already exist. No new join algorithm is introduced. |
| Catalog and record codec                  | Documents are ordinary JSON, with primary identity carried separately. `.select()` is currently a logical result projection.                                                                                                               |
| Primary index and commit path             | Immutable object references authenticate complete document bytes. Copy-on-write indexes and conditional Control Head publication bind a snapshot to one record version.                                                                    |
| Cache wrappers                            | Query page cache and transaction `ImmutableSnapshotCache` are bounded and verify immutable objects. Projected buffers must never enter them as complete objects. This rollout retains complete buffers.                                    |
| Memory, Disk and S3                       | All implement whole-object `get()`. Disk/S3 add protected physical envelopes with whole-payload digests. No existing capability safely authenticates arbitrary field ranges.                                                               |
| Recovery and GC                           | Reachability follows existing immutable object/index/history/control roots. No new object families or references are introduced.                                                                                                           |
| ORM and relations                         | Hydration bypasses entity constructors/initializers. Serialization uses present own properties, and Core upsert merges patches with existing documents. Add a projected-entity save regression test.                                       |
| Configuration, NestJS, CLI and migrations | Existing connection configuration forwards `database` options. The optimizer therefore uses that path without duplicating integration-specific settings or changing schema/migration contracts.                                            |
| Benchmarks and tests                      | Build first; use existing Vitest projects, independent reference execution, driver fixtures and the existing benchmark runner. Never equate fixture behavior with real AWS qualification.                                                  |

The implemented sequence was: baseline build/tests and measurements; planner/context abstraction;
shared candidate construction and completeness checks; explicit bounded statistics; configurable
cost model; CBO integration; shadow/differential qualification; existing materialization diagnostics;
cross-package tests, benchmarks, documentation and a Core Changeset. The persistence stage was
not started before qualifying the existing-operator rollout.

## Implemented contracts

`QueryPlanningService` resolves configuration once, owns a bounded statistics catalog and shares
both with database-created transactions. `PlanningContext` captures catalog, schema signature,
manifest generation, statistics, storage coefficients, resource limits, cancellation and overlay
flags. It is consumed synchronously; planning performs no additional storage I/O.

`CostBasedPlanner` first constructs the validated baseline. Additional candidates use
`RuleBasedPlanner.planCandidate()`, preserving the same residual predicates, logical projections,
ordering, aggregate, DISTINCT and boundary eligibility rules. `PlanCompiler` checks candidates
before ranking. Stable enumeration order and baseline-first ties keep plans deterministic. Explain
timing is separate from the deterministic physical plan.

Exploration covers collection scans, primary multi/range access, secondary multi/range access and
complete covering relational scans. Existing baseline union, late materialization, aggregation,
DISTINCT and boundary plans remain eligible. Independent intersections and join alternatives are
not enumerated. Direct primary/unique lookups and proven-empty plans retain the baseline fast path.

Supported strategies are `rule-based`, `cost-based` and `shadow`. The first remains the default.
Shadow ranking executes the baseline and reports its proposed alternative. Available objectives
are balanced, relative latency, throughput, memory and explicitly priced monetary cost.

Mutation selection, protected reads, `require-index` selections, pending write/schema overlays,
joins and cursor continuations retain Rule-Based planning with explicit diagnostic reasons. Missing,
stale, incompatible or low-confidence statistics and deterministic exploration-budget exhaustion
also fall back before execution. Validation, integrity, cancellation, admission, conflict and
unexpected programming errors are not swallowed or retried through another plan.

Supplied aggregate plans must exactly match a freshly reconstructed baseline or selected CBO
plan after removing non-semantic optimizer diagnostics. This does not authorize arbitrary supplied
plans. Existing external entity/join-plan restrictions remain intact.

## Statistics and costs

`analyze()` is an explicit bounded administrative scan of one captured snapshot. It installs no
partial result on failure. `setQueryStatistics()` supports explicit external estimates, validating
and copying them on admission. Statistics are process-local and cleared on close; no manifest,
WAL or persisted statistics layout changes.

Collection counts and serialized sizes, per-field sizes/null/missing fractions, bounded scalar
frequencies, index entry counts/sizes and capped composite-prefix cardinalities are collected.
Frequency tables exclude large scalar keys; JSON fields contribute size observations only.
Default analysis limits are 10,000 records, up to 16 MiB of input, and 64 distinct values per
tracked field/prefix. Collection schema analysis is bounded to 256 fields and 128 indexes.
The configurable statistics cache defaults to 1 MiB and evicts oldest admitted collections.

Record-budget overflow can require one extra record read to detect. Byte budgets are checked
after a bounded response. Existing query lifetime, cancellation and admission limits also apply.
No unrequested scans occur in ordinary planning. A schema-signature or manifest-generation
mismatch causes fallback; even a write to another collection invalidates generation freshness.

Costs use documented relative coefficients for Memory, Disk, S3 or custom storage. They estimate
tree pages, primary lookups, document reads, transfer, CPU/decoding/integrity work, group/DISTINCT
state, sorting/Top-K and working memory. Page reuse and the engine's 32-record lookup windows
are approximated. Collection scans remain serial even when a profile permits concurrent reads.
Union costs include document fetches performed by overlapping branches before deduplication.
LIMIT savings apply only where a pipeline can terminate early; blocking work retains its input.

Conjunctions use conservative marginal bounds rather than assuming independent fields. Unknown
ranges remain uncertain. Estimated zero cardinality never constructs an empty access operator.
Statistics, tree shape and cost coefficients remain estimates, with runtime checks unchanged.

Monetary scoring converts configured request and transfer prices into relative monetary units.
No provider prices are hardcoded and no pricing was configured for the recorded benchmarks.
Latency estimates are not calibrated milliseconds. Spill costs, join fan-out, live cache occupancy,
histograms, skew-aware composite frequencies and observed-cardinality feedback remain limitations.

## Materialization and compatibility

Available strategies are no materialization, existing index-only relational execution and complete
document reads. Logical projection still removes unrequested properties from the result. The
ORM keeps its existing automatic primary-key and relation hydration semantics. Partial entity
saves preserve unselected data through existing patch merging.

No physical field-read savings are claimed. Any observed read/byte reduction below comes from
selecting fewer candidate documents or using an existing covering index, not from transferring
only selected fields of a document.

Stable V1 JSON records, manifest/control/history formats, immutable references, Disk/S3 envelopes,
recovery, backup and GC layout remain unchanged. No migration or namespace admission change is
needed. Third-party drivers receive no new mandatory methods. Core gains compatible experimental
configuration, statistics and extension APIs; ORM/Query Builder signatures are unchanged. The
Changeset requests a Core minor addition and describes the sparse-index correction. Other
packages receive tests only; Changesets resolves any dependent workspace release requirements.

## Regression discovered and fixed

Seeded differential testing found a baseline entity-planner defect: an unrestricted sparse
ordering index could omit matching rows whose ordered field was missing. The same problem
applied to constrained compound prefixes with an unconstrained optional trailing component.
Access enumeration now applies the shared row-completeness proof before admitting those paths.
Existing regression expectations were retained; a focused regression and reference comparison
cover the correction. No safeguard was relaxed to accommodate CBO ranking.

## Validation

Before runtime changes, `pnpm build` passed and the full Vitest baseline passed **874 tests**, with
46 skipped (82 passing files and one skipped file). No pre-existing test failure was observed.

The full suite after the CBO, differential and driver integrations passed **899 tests**, with
46 skipped (84 passing files and one skipped file). The suite includes 50 seeded predicate
combinations compared against both Rule-Based execution and `ReferenceQueryExecutor`, aggregation
comparisons, logical projection, deterministic planning, no planning I/O inside a captured
transaction, stale/malformed estimates, budgets, cancellation, pending changes, external-plan
rejection, corruption propagation, Disk reopen/history/GC, S3 fixture execution and partial saves.

Targeted estimator/driver checks also passed. The final suite includes preservation of default
Rule-Based explain admission while a query iterator occupies the configured query slot.
Build and workspace type checking passed. These checks do not constitute exhaustive property,
crash-at-every-write, real AWS or all-strategy transactional qualification. Live-provider tests
remain opt-in and were not enabled.

## Remaining gates and release assessment

This is an experimental existing-operator rollout, suitable for controlled opt-in evaluation.
It is not qualified for promotion to the general default and is not the completed storage-aware
adaptive materialization feature requested in the initiative.

The next persistence gate requires a versioned field directory bound to an immutable record,
independently verified segments, complete/projected codecs, bounded native range reads in all
drivers and wrappers, protection against truncated/version-mismatched responses, and an admission
marker preventing older runtimes from writing an unsupported namespace. Migration, interruption
recovery, mixed versions, rollback, backup and GC must be qualified together. V1 whole-payload
digests cannot prove the integrity of a selectively retrieved field segment. Those safeguards
were preserved rather than bypassed.

Also outstanding are entity index-only projection/hydration qualification, combined index/document
materialization, a dedicated full-versus-projected materialization estimator, strict physical
projection, authenticated directory caching, range coalescing, per-record bounded materialization
decisions, actual field/range metrics, broader join/cursor/overlay CBO eligibility, richer statistics
and complete decision-quality/performance qualification. There is no projected-read option or
unconnected partial-read interface presented as completed functionality.

No commit, push, package publication or release was performed.

## Recorded benchmark results

Raw settings, pre-refactor baseline, initial failed attempts, intermediate qualification runs and
the latest `finalRuns` are retained in [optimizer-rollout.json](../../benchmarks/results/optimizer-rollout.json).
All 12 latest runs completed successfully. Earlier 100 KB/1 MB setup attempts exhausted the existing
transaction working-byte budget in both strategies. Write batches above 64 KiB were reduced; engine
resource limits were not weakened. Oversized scalar frequency keys are now excluded before encoding,
which avoids unnecessary temporary allocations during administrative analysis.

Node v26.13.1 on Linux, AMD Ryzen 5 4600G, using deterministic data and one query warmup.
Benchmark processes ran sequentially; the host was not exclusively reserved. OS/provider caches
were not flushed. Memory used 1,000 records and 20 repetitions at 10 KB; Disk and the in-process
S3 SDK fixture used 300 records and 10 repetitions. Additional Memory runs used 100 records at
1 KB/100 KB (10 repetitions), and 40 records at 1 MB (5 repetitions). Low-sample p95/p99 values
are coarse order statistics. No real AWS requests were made.

The skewed conjunction constrains a common Boolean and a selective category. The baseline selects
the Boolean index; the CBO selects the category index. Request and byte totals cover repeated explain
plus execution calls, including ordinary snapshot acquisition reads.

| Driver, 10 KB payload | p50 baseline → CBO (ms) | Adapter GETs baseline → CBO | Adapter payload bytes baseline → CBO |
| --------------------- | ----------------------: | --------------------------: | -----------------------------------: |
| memory                |          71.167 → 2.750 |                22,460 → 580 |              206,263,100 → 3,337,340 |
| disk                  |         248.154 → 7.640 |                 3,370 → 110 |                 32,430,050 → 592,050 |
| s3-fixture            |          54.889 → 2.452 |                 3,370 → 110 |                 30,957,500 → 545,720 |

In the S3 fixture, actual complete response-body bytes including envelopes fell from 31,469,740
to 562,440 (98.21%) for this workload. The improvement comes from avoiding candidate document
retrieval, not field-range projection. Adapter payload bytes exclude physical envelope overhead;
Disk physical file bytes were not instrumented.

At 1 KB, the unselective Memory query selected a collection scan instead of secondary access:
1,150 → 1,090 adapter GETs and 1,432,500 → 1,355,190 payload bytes. At larger sizes the CBO
retained secondary access. Existing covering aggregation continued to avoid original document payloads.

| Explicit analysis, 10 KB | Elapsed ms | Adapter reads | Payload bytes |
| ------------------------ | ---------: | ------------: | ------------: |
| memory                   |    117.417 |         1,067 |    10,323,585 |
| disk                     |    312.193 |           320 |     3,237,747 |
| s3-fixture               |     99.690 |           320 |     3,097,914 |

On the latest sample, roughly two repeated skewed Memory queries amortize explicit analysis
latency before another generation invalidates estimates. This is an illustration, not a maintenance
scheduling guarantee. Earlier measurements and their larger analysis overhead remain in the artifact.

The synchronous CBO planner p95 was below 1 ms for the 10 KB runs (up to 0.716 ms), but
1 KB samples reached 1.256 ms. End-to-end explain includes snapshot I/O and exceeded 1 ms
in multiple workloads. The target is not universally qualified.

Regressions remain visible: latest 100 KB Memory primary p50 rose from 1.307 to 2.598 ms,
and Disk covering grouping rose from 23.051 to 25.506 ms. These paths used identical storage
reads/bytes across strategies. Earlier runs also showed substantial primary/unselective regressions;
later runs improved some of those cases. Short separate-process runs with one warmup do not
isolate GC, scheduling, JIT and planner overhead sufficiently to explain every difference. No claim
of a regression-free rollout or primary-lookup performance qualification is made. Further repetitions
and profiling are required before promotion; the default remains Rule-Based.

No prices were configured, so monetary impact is not estimated. Peak process memory, spill I/O,
cold remote caches, network bandwidth/latency sweeps, concurrent-query throughput, range amplification,
segmented-format write/storage overhead, all projection ratios, every eligible alternative and real AWS
remain unmeasured. This is reproducible rollout evidence, not full acceptance or measured-best-plan
qualification.

## Files and package impact

New Core modules are `query/planner/query-planner.ts`, `query-planning-service.ts`,
`optimizer-options.ts`, `cost-based-planner.ts`, `cost-model.ts`, and the four modules in
`query/statistics/`. Integration modifies database/transaction entry points, Rule-Based candidate
construction, access enumeration, coverage, explain/physical-plan types, query metrics and exports.
New Core and Disk CBO tests accompany additions to the planner, ORM partial persistence and
S3 aggregate suites.

`benchmarks/optimizer.mjs`, its runner registration and raw results provide reproducibility.
Architecture, query optimization, storage-contract and benchmark guides, this report, generated
Core API documentation, documentation metadata/catalogs and the Core Changeset record scope and
compatibility. No driver runtime, ORM runtime, NestJS, CLI or migration runtime implementation
was changed. Dependencies and package versions were not changed.

## Final verification commands

- `pnpm build`: passed.
- `pnpm typecheck:only`: passed across the workspace.
- `pnpm test:run`: 899 passed, 46 skipped.
- `pnpm validate:docs`: passed, including 12 documentation validator tests.
- `pnpm validate:docs:examples`: 10 executable examples and 12 README blocks typechecked; all 10 examples ran.
- `pnpm pack:check:built`: 9 tarballs inspected; external ESM/CommonJS/TypeScript, ORM/NestJS and packed CLI lifecycle checks passed without publishing.
- `pnpm changeset:status`: Core minor addition plus dependent patch releases for ORM, NestJS, migrations and CLI recognized.
- `pnpm format:check` and `git diff --check`: passed.

Benchmark artifacts retain measurements from successive dirty working-tree snapshots. The final
Rule-Based explain admission preservation followed the timing sweep; it does not add storage
operations or change executed query results. Timings are recorded evidence rather than a final
release performance guarantee.

### Created files

- `.changeset/experimental-storage-aware-optimizer.md` (consumable release note).
- [benchmarks/optimizer.mjs](../../benchmarks/optimizer.mjs)
- [benchmarks/results/optimizer-rollout.json](../../benchmarks/results/optimizer-rollout.json)
- [docs/engineering-reports/optimizer-rollout-2026-12-08.md](../../docs/engineering-reports/optimizer-rollout-2026-12-08.md)
- [packages/core/src/**test**/cost-based-planner.spec.ts](../../packages/core/src/__test__/query/cost-based-planner.spec.ts)
- [packages/core/src/query/planner/cost-based-planner.ts](../../packages/core/src/query/planner/cost-based-planner.ts)
- [packages/core/src/query/planner/cost-model.ts](../../packages/core/src/query/planner/cost-model.ts)
- [packages/core/src/query/planner/optimizer-options.ts](../../packages/core/src/query/planner/optimizer-options.ts)
- [packages/core/src/query/planner/query-planner.ts](../../packages/core/src/query/planner/query-planner.ts)
- [packages/core/src/query/planner/query-planning-service.ts](../../packages/core/src/query/planner/query-planning-service.ts)
- [packages/core/src/query/statistics/selectivity-estimator.ts](../../packages/core/src/query/statistics/selectivity-estimator.ts)
- [packages/core/src/query/statistics/statistics-catalog.ts](../../packages/core/src/query/statistics/statistics-catalog.ts)
- [packages/core/src/query/statistics/statistics-collector.ts](../../packages/core/src/query/statistics/statistics-collector.ts)
- [packages/core/src/query/statistics/statistics.types.ts](../../packages/core/src/query/statistics/statistics.types.ts)
- [packages/storage-disk/src/**test**/cost-based-planner.spec.ts](../../packages/storage-disk/src/__test__/conformance/cost-based-planner.spec.ts)

### Modified files

- [benchmarks/README.md](../../benchmarks/README.md)
- [benchmarks/run.mjs](../../benchmarks/run.mjs)
- [docs/architecture/query-planner.md](../../docs/architecture/query-planner.md)
- [docs/architecture/storage-contract.md](../../docs/architecture/storage-contract.md)
- [docs/engineering-reports/README.md](../../docs/engineering-reports/README.md)
- [docs/performance/benchmark-inventory.json](../../docs/performance/benchmark-inventory.json)
- [docs/queries/optimization.md](../../docs/queries/optimization.md)
- [docs/reference/core-api.md](../../docs/reference/core-api.md)
- [packages/core/src/**test**/query-planner.spec.ts](../../packages/core/src/__test__/query/query-planner.spec.ts)
- [packages/core/src/database/duraxis-database.ts](../../packages/core/src/database/duraxis-database.ts)
- [packages/core/src/index.ts](../../packages/core/src/index.ts)
- [packages/core/src/query/context/query-context.ts](../../packages/core/src/query/context/query-context.ts)
- [packages/core/src/query/planner/access-path-enumerator.ts](../../packages/core/src/query/planner/access-path-enumerator.ts)
- [packages/core/src/query/planner/explain.ts](../../packages/core/src/query/planner/explain.ts)
- [packages/core/src/query/planner/physical-plan.ts](../../packages/core/src/query/planner/physical-plan.ts)
- [packages/core/src/query/planner/relational-planning.ts](../../packages/core/src/query/planner/relational-planning.ts)
- [packages/core/src/query/planner/rule-based-planner.ts](../../packages/core/src/query/planner/rule-based-planner.ts)
- [packages/core/src/transactions/transaction.ts](../../packages/core/src/transactions/transaction.ts)
- [packages/orm/src/**test**/generated-persistence.spec.ts](../../packages/orm/src/__test__/generated-persistence.spec.ts)
- [packages/storage-s3/src/**test**/aggregate.spec.ts](../../packages/storage-s3/src/__test__/driver/aggregate.spec.ts)
- [website-context/api-catalog.json](../../website-context/api-catalog.json)
- [website-context/content-manifest.json](../../website-context/content-manifest.json)
- [website-context/document-metadata.json](../../website-context/document-metadata.json)
