# Benchmarks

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
