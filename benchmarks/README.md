<p align="center">
  <img src="../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Benchmarks

## APSE fixed-policy engine comparison

After `pnpm build`, the integrated runtime harness compares CPSE JSON (the practical
default), CPSE Binary, and APSE Compact + Binary with fixed 4 KiB leaf and internal
pages and manual maintenance. Every mode records the configuration resolved by
`explainConfiguration()`, including codec `formatIdentity`, plus its driver,
dataset/workload, cache, runtime/platform, source commit, repetition, resource limits,
logical-state hash, integrity result and failures. Modes run in independent Node
processes with a rotated order. The raw combined artifact retains each mode row.

Diagnostic example:

```bash
APSE_RUNTIME_RECORDS=1000 APSE_RUNTIME_SAMPLES=100 APSE_RUNTIME_REPETITIONS=20 \
  APSE_RUNTIME_DRIVERS=memory APSE_RUNTIME_CACHE=warm \
  APSE_RUNTIME_MODES=cpse-json,cpse-binary,apse-compact-binary \
  APSE_RUNTIME_REQUIRE_QUALIFICATION=1 \
  node benchmarks/bench-apse-runtime.mjs benchmarks/results/apse-memory-warm.json
```

Qualification mode rejects fewer than 20 independent processes or 100 measured
operations per workload/run. A single command is one driver/scale/cache cell; repeat
for 1K and 10K, cold and warm, and Memory, Disk and `s3-live` as applicable. The
`s3-test-transport` fixture is not live AWS evidence. These settings establish the
minimum sample floor; the campaign still needs paired interval gates, reopen and
recovery evidence, resource bounds, and AWS evidence before any matching composition
can be promoted. Do not interpret a completed benchmark as an automatic pass.

The opt-in live AWS form is:

```bash
DURAXIS_S3_INTEGRATION=1 DURAXIS_S3_TEST_BUCKET=<isolated-test-bucket> \
  APSE_RUNTIME_DRIVERS=s3-live APSE_RUNTIME_RECORDS=1000 \
  APSE_RUNTIME_SAMPLES=100 APSE_RUNTIME_REPETITIONS=20 \
  APSE_RUNTIME_REQUIRE_QUALIFICATION=1 \
  node benchmarks/bench-apse-runtime.mjs benchmarks/results/apse-s3-live.json
```

AWS credentials are read through the SDK provider chain and are never copied into
the artifact. The harness generates a unique prefix and retains its objects for
operator inspection and cleanup; use an isolated test bucket and account for
storage/request charges. The artifact does not include document payloads.

## APSE automatic-maintenance qualification

After `pnpm build`, run `node benchmarks/qualify-apse-maintenance.mjs
benchmarks/results/apse-maintenance-campaign.json` to execute the full campaign.
Defaults are five fresh-process repetitions, 30 samples per workload, all three
record scales, all data distributions, cold/warm cache conditions, and Memory,
Disk and the S3 SDK test transport. Narrow subsets are available through the
`APSE_CAMPAIGN_*` variables documented in the [APSE qualification guide](../docs/architecture/apse/qualification.md).
Subsets are diagnostic and cannot qualify APSE.

The campaign preserves each raw per-driver/scale/distribution/cache artifact and
emits a combined JSON report. Run
`node benchmarks/summarize-apse-maintenance.mjs <report.json>` to recompute the
paired gate report. It includes process-level intervals, no-op and harmful-change
rates, prediction agreement, net p95 gain after observation and maintenance cost,
and paired instrumentation overhead. S3 fixture results remain local fixture
evidence, not AWS qualification.

## Storage-aware optimizer

After building, run `pnpm bench optimizer`. Set `BENCH_OPTIMIZER=rule-based|cost-based|shadow`,
`BENCH_DRIVER=memory|disk|s3-fixture`, `BENCH_SIZE`, `BENCH_REPEATS`, `BENCH_WARMUP`,
`BENCH_WORKLOAD` and `BENCH_DOCUMENT_BYTES`. Compare strategies sequentially with identical
settings. Automatic refresh and persistence are disabled for this controlled access-plan suite;
explicit analysis overhead is reported separately. End-to-end EXPLAIN includes snapshot
acquisition; optimizer planning excludes it. Historical rollout results and their regressions
remain in `results/optimizer-rollout.json` and the dated engineering report.

`node --expose-gc benchmarks/stabilization.mjs` compiles the four optimizer delivery baselines
in disposable directories and reuses these suites sequentially against the built working tree.
It writes `results/stabilization-qualification.json`, including actual bundle hashes, latency
samples, CPU, process memory samples, resource peaks, physical I/O and materialization counters.
Defaults are 80 optimizer records, 20 samples, 10 warmups and adaptive sizes 1 KiB, 100 KiB and
1 MiB. `BENCH_REPEATS`, `BENCH_WARMUP`, `BENCH_SIZES`, `BENCH_COMMITS`, `BENCH_SUITES` and
`BENCH_OUTPUT` select reproducible subsets. Historical Core bundles share current storage
drivers. Pre-adaptive commits run supported JSON configurations; segmented execution at
`a59d69c` used manifest V2 and is historical evidence only. The V1 comparison uses `32befd8`.
Pipeline runs include segmented and mixed snapshots, writer changes and refresh after mutations;
`BENCH_MIXED=1` also selects mixed snapshots when invoking `optimizer-workloads.mjs` directly.
Short-run tail percentiles are descriptive, and SDK fixture results are local measurements.

The recorded [stabilization qualification](results/stabilization-qualification.json) contains
75 runs and 2,122 measured cases; the [summary](results/stabilization-summary.json) retains all
comparisons. Across 864 matched adaptive cases, requests and bytes were unchanged; median
p50 ratios by driver/profile were 0.97–1.03 versus `32befd8`. Individual short-run cases reached
1.80x and remain in the data. A 25.9% JSON/Rule-Based S3 fixture slowdown did not reproduce in
[three alternating follow-up rounds](results/stabilization-followups.json) of 100 samples:
median round p50 was 2.110 ms before and 1.892 ms after, with five requests and 110,620 bytes
in both implementations. Early optimizer baselines shared the host with validation; avoid
interpreting their apparent speedups as isolated code effects. No universal CBO speedup or
live AWS result is claimed.

`node --expose-gc benchmarks/adaptive-materialization.mjs` compares complete reads, adaptive
reads and a selective control across 1 KiB, 10 KiB, 100 KiB, 1 MiB and 2 MiB records;
0.1%, 1%, 5%, 10%, 25%, 50%, 90% and 100% selected payload ratios; contiguous and fragmented
field placement; cold directories and warm caches. `BENCH_DRIVER` chooses Memory, Disk or
`s3-fixture`. `BENCH_SIZES`, `BENCH_REPEATS`, `BENCH_WARMUP`, `BENCH_INITIAL_WARMUP` and `BENCH_OUTPUT`
configure the run. Artifacts identify the Core bundle and benchmark source by SHA-256.
The selective control explicitly zeros request coefficients to measure the range alternative;
it is a diagnostic comparison, not the production profile. Cold reads include the directory
request; repeated reads use the same bounded directory cache. OS caches remain uncontrolled.

The matrix records samples, p50/p95/p99, throughput, CPU, before/after process memory, accounted
working-memory peak, actual native physical bytes/requests, directory reuse, coalesced gaps
and write bytes. The fixture separately records actual GET commands and response bytes.
`BENCH_LATENCY_MS` and `BENCH_BYTES_PER_MS` add explicit synthetic transport delays. They are
simulations, never AWS measurements. `BENCH_PROFILE_JSON` supplies explicit relative coefficients
for calibration; `BENCH_REQUEST_PRICE_USD` and `BENCH_TRANSFER_PRICE_PER_GB_USD` select an
illustrative monetary objective without assuming provider prices. Relative profiles and supplied pricing must match the
deployment before drawing economic conclusions. No live provider access or assumed prices
are used. See the [qualification report](../docs/engineering-reports/adaptive-materialization-2026-12-08.md)
for executed settings, tradeoffs and acceptance scope.

Build first with `pnpm build`. Implementations remain in this directory, shared stress workloads in `scripts/stress`, and historical machine-readable measurements in `results`. Dated interpretation and baseline details are in [write-path review](../docs/engineering-reports/write-path-review-2026-12-01.md) and [security review](../docs/engineering-reports/security-review-2026-12-01.md). Historical measurements are preserved as recorded; missing metadata cannot be reconstructed reliably.

| Domain                                            | Workload                                                  | Example after build                                            |
| ------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------- |
| Document validation and serialization             | small scalars and JSON payloads                           | `node benchmarks/document-validation.mjs`                      |
| Document paths, indexing, batch and memory        | validation, inserts, updates, indexed updates and batches | `node --expose-gc benchmarks/document-paths.mjs`               |
| Batch mutations, query selection and transactions | native and per-record mutations                           | `node benchmarks/mutations.mjs`                                |
| Concurrency and contention                        | independent and contended transactions                    | `node scripts/stress/concurrency-baseline.mjs 50 4 optimistic` |

These workloads exercise several domains but do not constitute dedicated driver, recovery, maintenance, or standalone B+ tree benchmarks. Disk, simulated S3 and real AWS measurements must never be pooled with memory results. Mutation benchmarks support `BENCH_DRIVER=memory` or explicit live `s3`, which writes to a unique prefix in a configured test bucket. Live runs can incur charges and leave objects; see the implementation before use. No live cloud benchmark is run by CI.

## Reproducible runs

`node benchmarks/run.mjs joins` compares native joins with the frozen pre-change RelationLoader algorithm (running on current Core) and individual indexed lookups. It covers one-to-one, one-to-many, many-to-many, nested/multiple joins, repeated/distinct keys, selective/unselective root predicates, and engine cold/warm runs. Configure `BENCH_DRIVER=memory|disk|s3`, `BENCH_SIZE`, `BENCH_FANOUT`, `BENCH_TAG_FANOUT`, `BENCH_BATCHES`, `BENCH_REPEATS`, and optional comma-separated `BENCH_WORKLOAD`. High fanout runs use a larger `BENCH_FANOUT` with a modest parent count. Disk creates and removes a dedicated temporary directory. S3 requires the existing explicit integration opt-in and test bucket, uses a unique prefix and retains objects; it records actual HTTP request attempts through its SDK request handler. See [join benchmark interpretation](../docs/engineering-reports/join-benchmarks-2026-12-02.md).

Join samples report p50/p95/p99 per completed entity query, root throughput, CPU, 5ms-sampled peak RSS/heap, storage operations, payload bytes, index page reads and S3 HTTP request attempts when running S3. Very short samples can complete between memory samples and Windows CPU accounting can be coarser than the operation. Cold means reopened engine; OS/provider caches remain uncontrolled. Page caches are query-local in both modes. The default run is a functional comparison, not a statistically robust capacity study.

`node benchmarks/run.mjs validation paths mutations joins concurrency` runs the selected suites in fresh processes and writes a JSON record and Markdown summary under `benchmarks/runs`. Omit suite names to run all suites. Set `BENCH_RUN_REPETITIONS` for independent process repetitions; `BENCH_ITERATIONS`, `BENCH_REPEATS`, `BENCH_SIZES`, and `BENCH_SIZE` configure workloads where supported. Record other deployment-specific settings alongside the artifact. Use a quiet machine, report the commit and dirty state, compare identical workload settings and driver configurations, and retain all results including regressions. The workflow is manually invoked, not required on pull requests.

The runner records machine, OS, Node, package versions, selected non-secret settings, command, timestamps, exit code and unmodified stdout/stderr. Each workload defines its own warmup, measured iterations and metrics: inspect its output. For example, the validation suite reports a median of batch-average timings, not individual-operation p99; do not compare it to the per-operation percentiles in other suites. Percentiles from few observations are unstable. CPU, RSS, event-loop delay, storage operations, bytes, conflicts, retries and request cost are not universally instrumented; absent fields mean **not measured**, never zero. Record payload size, dataset size, concurrency, provider, pricing and storage configuration when evaluating a run. Derive request cost only from observed operations and explicitly stated current pricing. The runner does not infer cloud costs or create missing metrics.

For a small smoke run in PowerShell:

```powershell
$env:BENCH_ITERATIONS = '10'
$env:BENCH_REPEATS = '1'
$env:BENCH_SIZES = '256'
$env:BENCH_SIZE = '20'
node benchmarks/run.mjs validation paths mutations concurrency
```

The paths suite enforces at least 10 iterations. Smoke settings establish that scripts execute, not meaningful performance baselines. The concurrency suite uses its own fixed arguments in the runner. Raw results can contain operational details; review artifacts before sharing.

`node --expose-gc benchmarks/security-hardening.mjs` measures storage point operations, Disk
compaction/reopen, B+Tree put/get/validation, transaction reads/writes, batches, oldest-outcome
lookup, history verification and supported local GC. `BENCH_ROOT` selects a separately built
checkout; `BENCH_SECURITY_SIZE` selects the dataset size (default 300). Run baseline and current
sequentially with identical settings on a quiet machine. It records per-operation samples,
throughput, p50/p95/p99, sampled heap/RSS/allocation volume, CPU, event-loop delay, adapter counts,
actual FileHandle.sync invocations and maintenance reports. p99.9 is omitted below 10,000 samples.
Instrumentation changes absolute timings and sampled peaks are not hard memory ceilings. This
suite does not measure AWS, power loss or independent-writer network latency. Existing mutation,
join and concurrency suites cover additional paths; keep those artifacts and limitations separate.

## Native aggregation

Run `pnpm bench aggregates` after building. Configure `BENCH_DRIVER=memory`, `disk`, or
`s3-fixture`, `BENCH_SIZES=1000,10000`, `BENCH_REPEATS`, and `BENCH_DOCUMENT_BYTES`.
Set `BENCH_WORKLOAD` to one aggregate workload name to run it in isolation.
The suite compares application grouping, native document/hash grouping, covering streaming
grouping, high-cardinality grouping, COUNT, indexed MIN/MAX, Top-K, selective access and overlays.
It records actual logical GETs/bytes, document GETs, latency samples, CPU, sampled process memory,
accounted query peaks, index visits and time to first result. SDK fixture runs do not measure
AWS network latency or real AWS service operations. OS caches are not forcibly flushed.

See [measured aggregation results](results/aggregates-2026-12-03.md) for the executed sizes,
measurements, resource limits and reproducibility details.

## Lifecycle, compatibility and recovery qualification

`node --expose-gc benchmarks/optimizer-workloads.mjs` measures aggregate/JOIN/cursor pipelines,
four concurrent projections, bounded analysis, relevant mutations and JSON/segmented write bytes.
Choose `BENCH_DRIVER=memory|disk|s3-fixture`, `BENCH_REPEATS` and `BENCH_OUTPUT`. The SDK fixture
is local. Analyses and per-record writes are measured separately from controlled query samples.

`node scripts/qualification/check-segmented-compatibility.mjs` builds reference commit Core in a temporary
directory, checks JSON compatibility and verifies that older runtimes can open and mutate mixed V1
namespaces before rejecting segmented references. Set
`BENCH_COMPAT_PERF=1` for three alternating rounds of 100 KB primary lookups (800 warmups and
400 samples/case); `BENCH_COMPAT_OUTPUT` changes the performance artifact destination.
`BENCH_PROFILE_DIR` enables separate 100 us inspector CPU captures of measured loops. Profiling
overhead is excluded from the ordinary timing artifact. `node scripts/qualification/check-segmented-disk-recovery.mjs`
qualifies closed Disk backup/restore, journal replay, interrupted/resumed conversion, integrity,
checkpoint, GC and mixed V1 reopen in disposable directories. Neither command mutates an application
database, publishes packages or uses cloud credentials.
