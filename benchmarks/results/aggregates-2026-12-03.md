<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Native aggregate measurements — 2026-12-03

Actual local measurements from the final benchmark suite, using Node 26.13.1. Each case contains three repetitions; p95/p99 with three repetitions are only the observed maximum, not reliable production tail estimates. All four workload configurations ran sequentially with a 256 MiB Node old-space limit on a shared 8 GB host. Timings are observations, not portable performance promises.

The S3 measurements use the actual S3StorageDriver with an in-process SDK transport fixture. They include Core JSON serialization, storage envelopes and driver logic. SDK HTTP middleware, signing, network serialization, AWS latency and billing are not exercised.

| Driver     | Records | Payload bytes | Workload                     | p50 ms | Document GETs | Logical GETs |  Peak accounted bytes |
| ---------- | ------: | ------------: | ---------------------------- | -----: | ------------: | -----------: | --------------------: |
| memory     |   1,000 |           256 | application-group            |  58.98 |         1,000 |        1,067 | not accounted by Core |
| memory     |   1,000 |           256 | native-document-hash         |  69.10 |         1,000 |        1,067 |                673714 |
| memory     |   1,000 |           256 | native-index-only-streaming  |  44.99 |             0 |           60 |                373616 |
| memory     |   1,000 |           256 | native-high-cardinality-hash |  56.07 |             0 |           60 |               1034912 |
| memory     |   1,000 |           256 | native-count                 |  26.99 |             0 |           67 |                667026 |
| memory     |   1,000 |           256 | native-min                   |   2.13 |             0 |            4 |                 15738 |
| memory     |   1,000 |           256 | native-max                   |   2.13 |             0 |            4 |                 23422 |
| memory     |   1,000 |           256 | native-top-k                 |  46.49 |             0 |           60 |                374672 |
| memory     |   1,000 |           256 | native-selective             |   7.51 |             0 |           10 |                 57756 |
| memory     |   1,000 |           256 | native-overlay               |  57.83 |             0 |           65 |                374758 |
| memory     |  10,000 |           256 | application-group            | 509.77 |        10,000 |       10,664 | not accounted by Core |
| memory     |  10,000 |           256 | native-document-hash         | 609.08 |        10,000 |       10,664 |               2598264 |
| memory     |  10,000 |           256 | native-index-only-streaming  | 407.57 |             0 |          486 |               1934414 |
| memory     |  10,000 |           256 | native-high-cardinality-hash | 510.17 |             0 |          486 |               8532890 |
| memory     |  10,000 |           256 | native-count                 | 253.21 |             0 |          664 |               2591576 |
| memory     |  10,000 |           256 | native-min                   |   2.51 |             0 |            4 |                 32268 |
| memory     |  10,000 |           256 | native-max                   |   2.51 |             0 |            4 |                 32116 |
| memory     |  10,000 |           256 | native-top-k                 | 415.14 |             0 |          486 |               1935470 |
| memory     |  10,000 |           256 | native-selective             |  48.15 |             0 |           53 |                400462 |
| memory     |  10,000 |           256 | native-overlay               | 421.76 |             0 |          492 |               1935556 |
| disk       |   1,000 |           256 | application-group            | 751.35 |         1,000 |        1,067 | not accounted by Core |
| disk       |   1,000 |           256 | native-document-hash         | 807.45 |         1,000 |        1,067 |                673714 |
| disk       |   1,000 |           256 | native-index-only-streaming  |  91.29 |             0 |           60 |                373616 |
| disk       |   1,000 |           256 | native-high-cardinality-hash | 103.07 |             0 |           60 |               1034912 |
| disk       |   1,000 |           256 | native-count                 |  76.00 |             0 |           67 |                667026 |
| disk       |   1,000 |           256 | native-min                   |   6.13 |             0 |            4 |                 15738 |
| disk       |   1,000 |           256 | native-max                   |   6.70 |             0 |            4 |                 23422 |
| disk       |   1,000 |           256 | native-top-k                 |  83.01 |             0 |           60 |                374672 |
| disk       |   1,000 |           256 | native-selective             |  14.07 |             0 |           10 |                 57756 |
| disk       |   1,000 |           256 | native-overlay               |  97.01 |             0 |           65 |                374758 |
| s3-fixture |   1,000 |           256 | application-group            | 185.73 |         1,000 |        1,067 | not accounted by Core |
| s3-fixture |   1,000 |           256 | native-document-hash         | 217.37 |         1,000 |        1,067 |                673714 |
| s3-fixture |   1,000 |           256 | native-index-only-streaming  |  63.17 |             0 |           60 |                373616 |
| s3-fixture |   1,000 |           256 | native-high-cardinality-hash |  69.33 |             0 |           60 |               1034912 |
| s3-fixture |   1,000 |           256 | native-count                 |  41.32 |             0 |           67 |                667026 |
| s3-fixture |   1,000 |           256 | native-min                   |   3.89 |             0 |            4 |                 15738 |
| s3-fixture |   1,000 |           256 | native-max                   |   3.42 |             0 |            4 |                 23422 |
| s3-fixture |   1,000 |           256 | native-top-k                 |  58.14 |             0 |           60 |                374672 |
| s3-fixture |   1,000 |           256 | native-selective             |  10.44 |             0 |           10 |                 57756 |
| s3-fixture |   1,000 |           256 | native-overlay               |  76.22 |             0 |           65 |                374758 |
| memory     |   1,000 |          4096 | application-group            |  69.71 |         1,000 |        1,067 | not accounted by Core |
| memory     |   1,000 |          4096 | native-document-hash         |  71.97 |         1,000 |        1,067 |                673714 |
| memory     |   1,000 |          4096 | native-index-only-streaming  |  44.21 |             0 |           60 |                373616 |
| memory     |   1,000 |          4096 | native-high-cardinality-hash |  51.96 |             0 |           60 |               1034912 |
| memory     |   1,000 |          4096 | native-count                 |  25.20 |             0 |           67 |                667026 |
| memory     |   1,000 |          4096 | native-min                   |   2.11 |             0 |            4 |                 15738 |
| memory     |   1,000 |          4096 | native-max                   |   2.05 |             0 |            4 |                 23422 |
| memory     |   1,000 |          4096 | native-top-k                 |  43.24 |             0 |           60 |                374672 |
| memory     |   1,000 |          4096 | native-selective             |   7.66 |             0 |           10 |                 57756 |
| memory     |   1,000 |          4096 | native-overlay               |  67.61 |             0 |           65 |                374758 |

For equivalent low-cardinality grouped COUNT/SUM workloads, covering execution removed every document GET: 1,000 → 0 on Memory, Disk and the S3 fixture, and 10,000 → 0 on Memory. Total logical GETs fell 1,067 → 60 (94.38%) at 1K and 10,664 → 486 (95.44%) at 10K. The query still reads manifest/index objects. A single MIN or MAX needed four total logical GETs in these workloads. Counts in the table use the middle repetition; every repetition is retained in the JSON. Logical bytes and operation counts are recorded separately from process CPU/RSS. Driver-internal wire bytes are not measured.

The native document/hash path additionally encodes typed grouping keys, runs reusable compensated kernels, accounts resource reservations, validates selections and produces relational records. The application baseline groups trusted values directly in a JavaScript Map. Their timings are reported above. The high-cardinality hash workload uses composite identifier/category groups and asserts its physical strategy; it is a separate workload from low-cardinality grouping. The covering streaming workload also asserts its plan.

## Reproduction and workload limits

```sh
pnpm build
NODE_OPTIONS=--max-old-space-size=256 BENCH_DRIVER=memory BENCH_SIZES=1000,10000 BENCH_REPEATS=3 pnpm bench aggregates
NODE_OPTIONS=--max-old-space-size=256 BENCH_DRIVER=disk BENCH_SIZES=1000 BENCH_REPEATS=3 pnpm bench aggregates
NODE_OPTIONS=--max-old-space-size=256 BENCH_DRIVER=s3-fixture BENCH_SIZES=1000 BENCH_REPEATS=3 pnpm bench aggregates
NODE_OPTIONS=--max-old-space-size=256 BENCH_DRIVER=memory BENCH_SIZES=1000 BENCH_DOCUMENT_BYTES=4096 BENCH_REPEATS=3 pnpm bench aggregates
```

Use BENCH_WORKLOAD to select one workload, BENCH_DOCUMENT_BYTES to vary payload size, and BENCH_SIZES for larger datasets. The suite accepts up to 1M rows, subject to existing driver and resource limits; MemoryStorageDriver defaults to 100,000 total objects and 256 MiB stored bytes, including index/history objects. Larger memory datasets require an explicitly configured higher-capacity driver. The suite covers low/high-cardinality grouping, selective predicates, composite indexing, first/repeated queries, pending-write overlays, COUNT, MIN/MAX and Top-K. Overlay samples include staging and transaction completion. Throughput divides dataset cardinality by observed query duration; for boundary queries it is equivalent-dataset throughput, not index entries scanned per second. Actual input/entry counts are reported separately.

First/repeated labels do not imply flushed OS caches; each query owns its existing bounded index cache. Truly cold disk/S3 cache latency was not measured. Initial 10K Disk and S3 fixture setup attempts exceeded the configured 300-second operation lifetime under host memory pressure; their actual errors are retained in failedLargerAttempts in the JSON. Consequently 100K/1M runs were not attempted. Missing AWS credentials did not prevent SDK fixture measurements. Real AWS S3 and an external network emulator were not exercised.

Global accumulator state is independent of committed row count; streaming grouping retains one group. Hash grouping and DISTINCT grow with cardinality until resource exhaustion. Measured context peaks include bounded B+Tree caches, overlays, decoded keys and sorting state, so total peaks can grow until upstream cache limits are reached. At 10K Memory rows, the measured covering streaming context peak was 1934414 bytes; the high-cardinality hash case used 8532890 bytes. These are different grouping cardinalities, not a pure operator-only memory comparison. Top-K retains K records in addition to upstream aggregate state; it does not bound a hash aggregate’s group table. Reported process heap/RSS peaks are samples taken during iteration and at the end, not allocation-profiler maxima.

The complete cases, CPU samples, first-result timings, latency samples, bytes, index pages, EXPLAIN paths and context metrics are in [the JSON artifact](aggregates-2026-12-03.json).

## Existing mutation-path checks

Both HEAD baseline and expanded Core were built separately. The existing `paths` suite ran first with 10 iterations, then sequentially with 50 iterations to investigate a noisy indexed-update sample. The following p50s use the 50-iteration follow-up (256-byte payloads); all raw samples and allocation profiles are retained in the JSON artifact.

| Workload        | Baseline p50 ms | Expanded p50 ms | Change |
| --------------- | --------------: | --------------: | -----: |
| validate-encode |           0.116 |           0.128 | +10.1% |
| insert          |           3.765 |           3.861 |  +2.6% |
| update          |           3.121 |           3.288 |  +5.4% |
| indexed-update  |           3.758 |           3.917 |  +4.2% |
| batch-20        |          16.638 |          17.611 |  +5.8% |

The initial indexed-update difference narrowed from about 25% to 4.2% in the longer follow-up. Document/index mutation algorithms were unchanged. The remaining small shared-host differences do not establish a stable regression; controlled dedicated-host profiling remains necessary before a production latency claim. Entity reads, joins, writes, migrations and drivers also passed the full regression suite.

## Architecture, validation and compatibility

Core extends the existing logical model, planner/compiler, access iterators, query context and executor. Relational operators consume the same row-producing access/filter/join pipeline and produce alias records before entity hydration. ORM builders remain immutable and execute through Core; NestJS replays their steps against the active repository and binds raw iterator lifetimes to transaction context. Existing persistent storage encodings, public entity query behavior and production dependencies are unchanged.

Coverage is proven per alias and per relevant row. Root and covered target scans use existing committed/pending index merges; incomplete sparse paths retain document fallbacks. Partially covered roots and targets evaluate safe covered predicates before bounded document retrieval. Qualified root grouping retains streaming order through joins. Native repository counts use primary/index-only aggregation, and joined getCount uses bounded COUNT DISTINCT on root identifiers.

Validation: **837 full-suite tests passed, 45 skipped**, across 78 test files. The final aggregate semantic file additionally passed 18 tests after adding explicit fractional/boolean/date cases (one new test after the full-suite run). Root builds, workspace type checks, packed consumer TypeScript aggregate inference, ESM/CommonJS exports and all nine package tarball checks passed. SQLite, randomized/reference, transaction overlay/conflict, cancellation, resource, raw ORM inference and NestJS integration cases ran. The full NestJS suite passed 92 tests on installed Nest 12.6.3. Isolated aggregate consumer smoke tests also passed on Nest 10.4.22 and 11.2.9. They cover default/named injected repositories, pending writes, rollback and iteration after closure; they are not full older-major regression-suite runs. The Nest 10 smoke exposed a metadata-hash collision caused by bigint driver state; factory-backed options and private registration identities fix it.

Run `node scripts/fixtures/nestjs-aggregation-smoke.mjs` against the workspace build, or pass an installed consumer directory containing its package.json and dependencies to check another supported Nest major. The same fixture runs during `pnpm pack:check:built`. Prettier, documentation links and diff whitespace checks passed; the repository has no standalone lint command. No package versions were changed and nothing was published.

New relational APIs intentionally support declared scalar columns, not JSON projections/aggregation; locking and cursors are rejected. Arithmetic uses compensated IEEE-754 numbers, not exact decimals. Hash/DISTINCT and full result sorting remain bounded by configured memory, without external spill aggregation. MIN/MAX boundaries are selected for a single eligible aggregate; mixed selections share one traversal. Transaction-local schema changes can require document paths until commit. Legacy unpaired-surrogate string keys require conservative document verification when lossless index decoding cannot be proven. These are explicit execution limits; no successful partial aggregate is silently substituted.

## Implementation file inventory

The index-key decoder and its decoding tests were existing prerequisites, preserved and consumed by index-only scans. The S3 transport was extracted for reuse by tests and benchmarks; no production storage-driver implementation changed. Minor Changesets cover Core, ORM and NestJS.

- [Core changelog](../../packages/core/CHANGELOG.md)
- [benchmarks/README.md](../README.md)
- [benchmarks/aggregates.mjs](../aggregates.mjs)
- [benchmarks/results/aggregates-2026-12-03.json](aggregates-2026-12-03.json)
- [benchmarks/results/aggregates-2026-12-03.md](aggregates-2026-12-03.md)
- [benchmarks/run.mjs](../run.mjs)
- [packages/core/README.md](../../packages/core/README.md)
- [packages/core/src/\_\_test\_\_/aggregate.spec.ts](../../packages/core/src/__test__/query/aggregate.spec.ts)
- [packages/core/src/database/duraxis-database.ts](../../packages/core/src/database/duraxis-database.ts)
- [packages/core/src/index.ts](../../packages/core/src/index.ts)
- [packages/core/src/indexes/\_\_test\_\_/index-key-decoding.spec.ts](../../packages/core/src/indexes/__test__/index-key-decoding.spec.ts)
- [packages/core/src/indexes/index-key.ts](../../packages/core/src/indexes/index-key.ts)
- [packages/core/src/query/aggregation/kernels.ts](../../packages/core/src/query/aggregation/kernels.ts)
- [packages/core/src/query/context/query-context.ts](../../packages/core/src/query/context/query-context.ts)
- [packages/core/src/query/executor/operators/batched-index-join.ts](../../packages/core/src/query/executor/operators/batched-index-join.ts)
- [packages/core/src/query/executor/operators/index-only.ts](../../packages/core/src/query/executor/operators/index-only.ts)
- [packages/core/src/query/executor/operators/relational-operators.ts](../../packages/core/src/query/executor/operators/relational-operators.ts)
- [packages/core/src/query/executor/query-executor.ts](../../packages/core/src/query/executor/query-executor.ts)
- [packages/core/src/query/model/join-schema.ts](../../packages/core/src/query/model/join-schema.ts)
- [packages/core/src/query/model/query.ts](../../packages/core/src/query/model/query.ts)
- [packages/core/src/query/model/relational.ts](../../packages/core/src/query/model/relational.ts)
- [packages/core/src/query/planner/explain.ts](../../packages/core/src/query/planner/explain.ts)
- [packages/core/src/query/planner/physical-plan.ts](../../packages/core/src/query/planner/physical-plan.ts)
- [packages/core/src/query/planner/plan-compiler.ts](../../packages/core/src/query/planner/plan-compiler.ts)
- [packages/core/src/query/planner/relational-planning.ts](../../packages/core/src/query/planner/relational-planning.ts)
- [packages/core/src/query/planner/rule-based-planner.ts](../../packages/core/src/query/planner/rule-based-planner.ts)
- [packages/core/src/query/testing/reference-query-executor.ts](../../packages/core/src/query/testing/reference-query-executor.ts)
- [packages/core/src/query/validation/query-validator.ts](../../packages/core/src/query/validation/query-validator.ts)
- [packages/core/src/query/validation/relational-validator.ts](../../packages/core/src/query/validation/relational-validator.ts)
- [packages/core/src/transactions/transaction.ts](../../packages/core/src/transactions/transaction.ts)
- [packages/nestjs/README.md](../../packages/nestjs/README.md)
- [packages/nestjs/src/\_\_test\_\_/transactional-providers.spec.ts](../../packages/nestjs/src/__test__/transactional-providers.spec.ts)
- [packages/nestjs/src/duraxis.module.ts](../../packages/nestjs/src/duraxis.module.ts)
- [packages/nestjs/src/transactions/transaction-aware.repository.ts](../../packages/nestjs/src/transactions/transaction-aware.repository.ts)
- [packages/orm/README.md](../../packages/orm/README.md)
- [packages/orm/src/\_\_test\_\_/aggregates.spec.ts](../../packages/orm/src/__test__/aggregates.spec.ts)
- [packages/orm/src/query/query-builder.ts](../../packages/orm/src/query/query-builder.ts)
- [packages/orm/src/repository/repository.ts](../../packages/orm/src/repository/repository.ts)
- [packages/storage-s3/src/\_\_test\_\_/aggregate.spec.ts](../../packages/storage-s3/src/__test__/driver/aggregate.spec.ts)
- [packages/storage-s3/src/\_\_test\_\_/fake-s3.transport.ts](../../packages/storage-s3/src/__test__/driver/fake-s3.transport.ts)
- [packages/storage-s3/src/\_\_test\_\_/fake-s3.ts](../../packages/storage-s3/src/__test__/driver/fake-s3.ts)
- [scripts/fixtures/nestjs-aggregation-smoke.mjs](../../scripts/fixtures/nestjs-aggregation-smoke.mjs)
- [scripts/packaging/validate-packages.mjs](../../scripts/packaging/validate-packages.mjs)
