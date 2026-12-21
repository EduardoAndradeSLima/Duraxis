<p align="center">
  <img src="../../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# APSE qualification evidence

APSE is experimental and opt-in. CPSE remains the default. The evidence below is intentionally workload-specific: it does not show universal superiority and does not meet the current performance qualification gates. The machine-readable [qualification results](qualification-results.json), raw benchmark artifacts in this directory and benchmark scripts in `scripts/` are the reproducible evidence sources. See the shared [benchmark methodology](../../performance/methodology.md) for measurement and interpretation rules.

## Conformance is not AWS qualification

The physical codec integration matrix has 24 cases: CPSE/APSE × JSON/Segmented/Binary/custom codec × Memory/Disk/S3 SDK test transport. The S3 cases use the repository's fake SDK transport. They validate the driver contract and integration path; they are not live AWS latency, reliability, pricing or operational results. No live AWS qualification is claimed.

The matrix does not replace historical admission, cross-version CPSE persistence, corruption, transaction, recovery or resource-boundary tests. See [compatibility](../../reference/compatibility.md) and the [physical storage architecture](../physical-storage-strategies.md) for persisted identity and supported reopening rules.

## Measured trade-offs

The competitive runtime observations use isolated Memory processes, identical logical workloads and matching final logical-state hashes. The 1K artifact has 30 timed iterations per mode; the 10K artifact has five. The complete artifacts include per-operation latency, CPU, bytes, requests, resource peaks and tree inventories. These sample counts are descriptive and do not establish stable tail latency.

### 1K records

| Mode           | Retained Core bytes | Index page bytes | Projection bytes / 30 | Projection requests / 30 | Projection p95 | Insert bytes / 30 |
| -------------- | ------------------: | ---------------: | --------------------: | -----------------------: | -------------: | ----------------: |
| CPSE JSON      |           4,026,392 |        3,336,433 |               440,130 |                      150 |        3.42 ms |           927,796 |
| CPSE Segmented |           5,395,923 |        3,662,510 |               511,310 |                      154 |        3.82 ms |         1,032,866 |
| APSE Compact   |           5,249,191 |        4,562,869 |               456,986 |                      120 |        2.55 ms |         1,090,322 |
| APSE Grouped   |           5,506,937 |        4,729,095 |               456,002 |                      132 |        3.69 ms |         1,092,494 |
| APSE Selective |           5,688,717 |        4,727,259 |               462,638 |                      128 |        3.97 ms |         1,097,486 |
| APSE Adaptive  |           5,247,661 |        4,561,339 |               456,986 |                      120 |        2.63 ms |         1,090,322 |

Against CPSE JSON, APSE Compact retained 30.4% more Core bytes and wrote 17.5% more bytes in this insert workload. It transferred 3.8% more projection bytes while issuing 20% fewer projection requests. Projection p95 was lower in this sample, but insert p95 was higher (15.46 ms vs 13.26 ms). These results show a trade-off, not an overall win. Source data and final-state hashes are in [the 1K Memory artifact](runtime-benchmark-competitive-1k.json).

### 10K records

| Mode           | Retained Core bytes | Index page bytes | Pages |
| -------------- | ------------------: | ---------------: | ----: |
| CPSE JSON      |            18.59 MB |         12.55 MB | 3,700 |
| CPSE Segmented |            29.62 MB |         14.07 MB | 3,701 |
| APSE Compact   |            21.44 MB |         15.41 MB | 1,657 |
| APSE Grouped   |            22.77 MB |         15.90 MB | 1,729 |
| APSE Selective |            24.44 MB |         15.90 MB | 1,729 |
| APSE Adaptive  |            21.44 MB |         15.42 MB | 1,657 |

In this bounded large-record mix, APSE Compact retained 15.4% more Core bytes and 22.9% more index page bytes than CPSE JSON. Its range p95 was 430.9 ms vs 329.8 ms and insert bytes were 298 KB vs 200 KB; projection p95 was lower (3.31 ms vs 7.77 ms), while projection bytes were higher (110 KB vs 90 KB). The 10K artifact is [runtime-m17-10k-m8.json](runtime-m17-10k-m8.json). Counts over 64 excluded reorganization because the existing maintenance query path exceeded its default working-set limit.

### Codec CPU and format costs

Single-run codec measurements report phases separately and are directional, not repeated qualification trials. For the sparse sample, DBF1 APSE Compact used 74 bytes compared with 43 bytes for CPSE JSON; APSE encode CPU was 29.01 µs/op compared with CPSE's 4.14 µs/op in the recorded after-run. Wide APSE encoding moved from 210.21 to 174.61 µs/op across the recorded optimization comparison, but remained slower than CPSE's 94.79 µs/op. APSE decode improved for some workloads and regressed for others. See [codec benchmark before](codec-benchmark-m6-before.json), [after](codec-benchmark-m6-after.json), [phase profile](codec-performance-after.json), and [runtime profile summary](runtime-profile-m6.json).

The 64-row page candidate sweep and later direct-byte page microbenchmarks show that some APSE page paths became cheaper, but the small runs do not establish workload-wide advantages. The artifacts are [page sweep](runtime-m8-pages-64.json), [codec profile counters](codec-m8-profile.json), and [direct-write profile](codec-m11-after-direct-profile.json). DBM1/DBF1/DBP1 bytes remain unchanged; the measured storage and CPU results did not justify new persisted formats.

## Limits and release verdict

- 100K and 1M record qualification runs, repeated cold/warm trials, and complete driver/workload comparisons are not available in this evidence set.
- Peak memory, allocation behavior, tree occupancy, reorganization cost and per-driver economics still need broader repeated measurements.
- The S3 SDK test transport is not live AWS. Live service behavior is outside this qualification and must not be inferred from fixture runs.
- APSE has not met retained-storage, write-amplification and cross-workload latency goals. Projection request reductions in some samples do not offset those regressions.

**Verdict: APSE remains experimental and opt-in.** Keep CPSE as the default for stable deployments. The evidence and raw inputs are retained so later runs can compare the same semantics and workloads without changing persisted bytes.

## Reproduce local evidence

Run after building the checkout. These commands do not contact AWS:

```bash
pnpm build
node benchmarks/bench-apse-codecs.mjs
node benchmarks/bench-apse-runtime.mjs
node benchmarks/summarize-apse-profile.mjs
pnpm exec vitest run packages/core/src/__test__/physical/codecs/physical-codec-combinations.spec.ts --no-file-parallelism
```

The runtime benchmark supports 1K, 10K and 100K record counts; 1M is opt-in with `APSE_RUNTIME_STRESS=1`. Preserve raw outputs and compare each workload and metric separately. Do not treat fixture transport as AWS validation or use aggregate averages to hide a regression.
