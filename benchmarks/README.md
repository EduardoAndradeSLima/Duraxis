# Benchmarks

Build first with `pnpm build`. Implementations remain in this directory, shared stress workloads in `scripts/stress`, and historical machine-readable measurements in `results`. Dated interpretation and baseline details are in [write-path review](../docs/write-path-review-2026-12-01.md) and [security review](../docs/security-review-2026-12-01.md). Historical measurements are preserved as recorded; missing metadata cannot be reconstructed reliably.

| Domain                                            | Workload                                                  | Example after build                                            |
| ------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------- |
| Document validation and serialization             | small scalars and JSON payloads                           | `node benchmarks/document-validation.mjs`                      |
| Document paths, indexing, batch and memory        | validation, inserts, updates, indexed updates and batches | `node --expose-gc benchmarks/document-paths.mjs`               |
| Batch mutations, query selection and transactions | native and per-record mutations                           | `node benchmarks/mutations.mjs`                                |
| Concurrency and contention                        | independent and contended transactions                    | `node scripts/stress/concurrency-baseline.mjs 50 4 optimistic` |

These workloads exercise several domains but do not constitute dedicated driver, recovery, maintenance, or standalone B+ tree benchmarks. Disk, simulated S3 and real AWS measurements must never be pooled with memory results. Mutation benchmarks support `BENCH_DRIVER=memory` or explicit live `s3`, which writes to a unique prefix in a configured test bucket. Live runs can incur charges and leave objects; see the implementation before use. No live cloud benchmark is run by CI.

## Reproducible runs

`node benchmarks/run.mjs validation paths mutations concurrency` runs the selected suites in fresh processes and writes a JSON record and Markdown summary under `benchmarks/runs`. Omit suite names to run all four. Set `BENCH_RUN_REPETITIONS` for independent process repetitions; `BENCH_ITERATIONS`, `BENCH_REPEATS`, `BENCH_SIZES`, and `BENCH_SIZE` configure workloads where supported. Record other deployment-specific settings alongside the artifact. Use a quiet machine, report the commit and dirty state, compare identical workload settings and driver configurations, and retain all results including regressions. The workflow is manually invoked, not required on pull requests.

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
