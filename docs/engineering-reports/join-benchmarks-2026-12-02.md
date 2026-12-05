<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Join benchmark review: 2026-12-02

These are local, small-dataset measurements on Windows 10.0.26200, Node 24.21.0, Intel Core 5 120U. They establish reproducibility and expose trade-offs; they are not a production capacity or S3 cost study. All strategies validate equivalent hydrated IDs and relationship graphs.

## Reproduction and evidence

Build with `pnpm build`, then run `node benchmarks/run.mjs joins`. The runner records the base commit, dirty working-tree state, platform, package versions, non-secret settings, command, raw stdout/stderr and exit status. Each query sample records latency, throughput inputs, CPU, sampled RSS/heap, logical storage operations, payload bytes and index page reads. Actual HTTP request attempts are recorded only in live S3 mode.

- [joins-memory-delivery raw evidence](../../benchmarks/results/joins-memory-delivery/2026-12-02t15-24-53-709z-13568.json): 16 parents, fanout 4, tags per child 1, 5 measured repetitions per scenario, batches 4, 16, 64.
- [joins-disk-delivery raw evidence](../../benchmarks/results/joins-disk-delivery/2026-12-02t15-25-30-427z-31660.json): 8 parents, fanout 4, tags per child 1, 3 measured repetitions per scenario, batches 4, 64.
- [joins-high-fanout-delivery raw evidence](../../benchmarks/results/joins-high-fanout-delivery/2026-12-02t15-26-23-331z-14504.json): 4 parents, fanout 64, tags per child 4, 3 measured repetitions per scenario, batches 8, 64.

The comparator is a benchmark-only snapshot of RelationLoader from commit `1c7f2c3dd7d94bdcd1dabe3d33e9ad70c43550c8`, running against the current Core. Its lookup primitives therefore also benefit from Core multi-lookup improvements. This is an algorithm comparison, not a comparison against an old release binary. The individual baseline performs sequential indexed lookups. No baseline intentionally uses full target scans.

Native queries use shared snapshots. The historical loader and individual baselines retain their separate-query behavior; identical read-only seeds make graph comparisons valid here, but that baseline does not demonstrate snapshot consistency under concurrent writes.

## Warm, nonselective entity queries

The following p50 values are milliseconds per complete entity query, native batch 64. Reads include manifest/control, documents and index pages. The page column counts actual storage reads for B+Tree nodes, not cached traversal visits.

| Driver / dataset   | Relationship  | Legacy loader p50 | Native p50 | Individual p50 | Reads legacy -> native | Index page reads legacy -> native |
| ------------------ | ------------- | ----------------: | ---------: | -------------: | ---------------------: | --------------------------------: |
| memory             | one-to-one    |              5.15 |       3.36 |          21.73 |               41 -> 38 |                            7 -> 5 |
| memory             | one-to-many   |              5.43 |       4.67 |          17.04 |               95 -> 92 |                          13 -> 11 |
| memory             | many-to-many  |             26.20 |      22.71 |         274.82 |             163 -> 158 |                          16 -> 13 |
| memory             | nested        |             16.13 |      16.34 |         153.07 |             115 -> 108 |                          16 -> 11 |
| memory             | multiple      |             17.82 |      18.67 |          84.23 |             116 -> 110 |                          17 -> 13 |
| memory             | repeated-keys |             12.97 |      13.68 |         114.76 |               91 -> 88 |                            9 -> 7 |
| memory             | distinct-keys |              9.80 |      11.69 |          34.51 |               40 -> 37 |                            6 -> 4 |
| disk               | one-to-one    |             42.64 |      43.69 |          92.89 |               24 -> 21 |                            6 -> 4 |
| disk               | one-to-many   |            110.43 |      94.76 |         172.90 |               50 -> 47 |                            8 -> 6 |
| disk               | many-to-many  |            178.29 |     168.14 |         805.70 |               85 -> 80 |                           10 -> 7 |
| disk               | nested        |            140.83 |     132.94 |         516.51 |               62 -> 55 |                           11 -> 6 |
| disk               | multiple      |            143.13 |     148.25 |         348.13 |               62 -> 56 |                           11 -> 7 |
| disk               | repeated-keys |             93.43 |      88.66 |         375.38 |               49 -> 46 |                            7 -> 5 |
| disk               | distinct-keys |             49.17 |      50.10 |         106.87 |               23 -> 20 |                            5 -> 3 |
| memory / fanout 64 | one-to-many   |             15.48 |      15.36 |          16.72 |             299 -> 295 |                          37 -> 34 |
| memory / fanout 64 | many-to-many  |            269.05 |     189.96 |        2717.41 |           1572 -> 1414 |                        282 -> 129 |
| memory / fanout 64 | multiple      |             42.20 |      40.04 |          50.95 |             308 -> 300 |                          41 -> 35 |
| memory / fanout 64 | repeated-keys |             33.04 |      36.18 |         520.82 |             284 -> 280 |                          22 -> 19 |

Native joins reduced read counts in these displayed cases, while latency did not improve uniformly. Small memory queries can pay more for key grouping, qualified row fields, resource accounting and identity hydration than they save in storage I/O. Multiple to-many joins can multiply rows before root aggregation. The high-fanout repeated-key and one-to-many cases are particularly useful regression probes; inspect all batch sizes rather than selecting only the fastest sample. Record-group caches reduce repeated retrieval but do not remove graph construction cost. The implementation removes the redundant representative binding from aggregated root results to avoid serializing that binding twice.

## Regression investigation and measurement limits

An exploratory five-repetition memory run showed a 1.92x slowdown for a selective warm one-to-many query at batch 64 (7.12ms native versus 3.71ms loader). A [30-repetition rerun](../../benchmarks/results/joins-selective-investigation/2026-12-02t15-16-05-570z-24140.json) did not reproduce that result: 4.41ms native versus 6.07ms loader. This is evidence of substantial variance, not proof that regressions cannot occur. Other cases in the final table retain small-query or high-fanout regressions. No global speedup is claimed.

The exploratory runs in the other `joins-*` result directories are retained, including regressions. Seed layout, read-window scheduling and redundant binding handling evolved during investigation; use the delivery directories for the final comparison. The final implementation conservatively sizes concurrent object-read windows from the working-memory budget, document byte ceiling and pending-operation limit, with a hard maximum of eight. This reserves room for both storage buffers and decoded records.

Cold means reopening the engine before each measured query, after initialization; warm means an equivalent query precedes measurement on the same engine. The existing page cache is query-local in both cases. OS filesystem caches, memory-driver residency and provider caches are uncontrolled. These labels do not mean cold versus warm physical disks or S3. CPU measurements on Windows can have coarser resolution than short queries. A 5ms memory sampling interval can miss brief peaks. p95/p99 from three or five observations are coarse order statistics; the raw samples are provided so they cannot be mistaken for robust tail-latency estimates. Strategies run in a fixed order and multiple independent process repetitions are recommended for deployment decisions.

S3 opt-in and a test bucket were absent in this environment. No live S3 benchmark, request count, latency, transferred-byte result or infrastructure-cost reduction is claimed. The benchmark supports an explicitly configured live S3 adapter and counts SDK HTTP attempts. S3 transport integration tests validate semantics, not cloud performance. Disk and memory measurements are kept separate.

## Remaining limits

The planner retains driving-collection order and has no statistics-based join reordering. Opaque document objects require full object reads even for projected columns. Match groups and complete root graphs have no join spill implementation and fail explicitly when the working budget is insufficient. The existing sort spill policy remains available for global ordering. These constraints should be considered when selecting batch sizes and designing high-cardinality queries.
