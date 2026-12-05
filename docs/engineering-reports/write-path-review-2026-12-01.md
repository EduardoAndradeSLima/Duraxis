<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Primary identities and write-path follow-up

This review uses `a016c22` as its baseline, covering that commit and its predecessor `dac2bda` on `feat/improve-colums-props`. It follows the [original security review](security-review-2026-12-01.md). The original benchmark artifact remains historical evidence; the measurements below compare against the security implementation immediately before this follow-up.

## Correctness

Record identities are stored in B+Tree keys, outside the JSON document body. Commit-time schema scans validated the body but omitted the identity. A migration could therefore publish primary-column minimum/maximum, string length or generation constraints that existing keys violated. Each streamed row now validates its identity through the same Core column normalizer used by writes before schema publication. Primary-column type/name changes on populated collections retain their existing rejection behavior.

Schema-only snapshot advancement and failed storage CAS publication return through this scan. Record-dependent migrations retain snapshot conflicts. Rejection publishes neither the target schema, associated writes nor migration metadata. Tests cover numeric bounds, Unicode string lengths, generated UUID/increment restrictions, valid concurrent identities, invalid concurrent identities, atomic rollback, reopening and integrity verification. Numeric primary keys already require safe integers, so fractional identities cannot be inserted even without an explicit integer constraint.

Memory uses deterministic transaction barriers. Disk tests reopen the physical database after rejected primary-key tightening. Independent S3 clients use deterministic barriers at control-head CAS for both a losing writer and a losing migration. Existing tests continue to cover competing alterations and unrelated schema publications.

## Measured bottlenecks and implementation

An initial V8 CPU profile of validation/encoding identified the iterative token serializer as the largest sampled application hotspot (278 self samples), followed by structural inspection, estimation and cloning. Inspector allocation sampling of the broader write workload identified unnecessary document decoding in secondary-index preparation and repeated upsert decoding. Allocation profiles include collected objects, unlike a retained-heap-only snapshot.

Changes are limited to existing document, transaction and index paths:

- Capture performs structural validation and working estimation together, reserves the existing scope, then clones once. No caller-owned graph survives asynchronous capture.
- Generation reuses structural validation of captured JSON and immutable defaults. Scalar/date normalization and nullable-column checks remain in place. The final owned document receives a combined structural, depth and working-size traversal; its synchronous result also selects the encoder.
- Native `JSON.stringify()` handles structurally validated documents up to depth 128 when three times the existing working estimate fits the configured document byte limit. That conservative bound covers escaping, keys and punctuation. The threshold selects an implementation; it does not change accepted depths. Other documents use the iterative serializer, which checks cumulative bytes before emitting more tokens. Both paths enforce exact UTF-8 size.
- No encoding proof is cached on caller-owned mutable values. The transaction's final proof is consumed synchronously after its last asynchronous record lookup. Public encoding validates afresh. Proxies, accessors, hooks, hidden properties, unsupported values, cycles and sparse arrays are still rejected before native encoding can observe them.
- The estimator uses indexed key frames instead of per-object generators and iterator-result allocations. Descriptor reads and native proxy checks remain.
- Upsert passes its first raw record read to the existing reserved decoding path instead of decoding and reading the record again.
- Secondary-index preparation collects decoded before/after changes lazily, only for unchanged indexes. A collection without secondary indexes needs no such work; a newly defined index rebuilds from the new primary root as before. Index removal and unique/indexed mutation semantics are unchanged.

No dependency, configuration option, binary format, global cache, resource manager or transaction protocol was added. Public APIs are unchanged. `normalizeOwnedDocument` and encoding measurements remain internal helpers. Working estimates remain estimates, not an exact V8 heap cap; resource reservations have not been reduced to achieve benchmark gains.

## Verification

- Baseline reproduction: the original built `a016c22` successfully published primary minimum 2 while identity 1 remained stored. The new regressions reject that publication.
- `pnpm build`: all packages passed.
- `pnpm typecheck:only`: all packages passed.
- `pnpm exec vitest run --maxWorkers 1 --testTimeout 30000 --hookTimeout 30000`: **715 passed, 46 skipped**. Skips remain the 44 opt-in live S3 tests and two Windows-incompatible signal cases.
- Core/Disk/S3 targeted suite: 439 passed and 45 skipped before the final public-normalization regression was added; the complete run includes it.
- `pnpm validate:manifests`, `pnpm validate:artifacts`, Changeset status, repository Prettier check and `git diff --check`: passed. There is no separate lint script.

New tests exercise native/iterative byte equivalence, escaping, numeric extremes, null-prototype objects, deep fallback, exact UTF-8 byte boundaries, custom depth limits, repeated calls after malicious reference mutation, and declared Date/undefined semantics. Existing resource, cancellation, rollback, streaming, indexed mutation and security instrumentation suites also pass.

## Comparative measurements

The [raw artifact](../../benchmarks/results/write-path-review.json) includes all 15 paired workloads, p50/p95/p99 latency, RSS, start/end/after-GC heap and external memory, sampled allocations, event-loop delay and CPU-profile summaries. Both implementations ran in separate fresh Node v24.21.0 processes, baseline then current, after the test/type/build workers finished. Both used Memory storage and the same explicitly configured resource budgets. Only the built Core differs; storage code is unchanged.

Text payload sizes are 256 B, 32 KiB and 256 KiB; each JSON payload additionally contains 32 small objects. Point/encoding workloads have 100 measured operations after ten warmups. Batches have twenty measured operations of twenty upserts after three warmups to bound stored commit history; batch p99 is therefore just the largest of twenty observations. Warmups are excluded. Throughput includes scheduling/memory sampling overhead; latency measures each operation. Explicit GC runs between cases, not between individual measured operations.

| Workload        | Text bytes | Documents/s baseline → current | Throughput change | Sampled allocation change | Peak heap MiB baseline → current | Peak RSS MiB baseline → current |
| --------------- | ---------: | -----------------------------: | ----------------: | ------------------------: | -------------------------------: | ------------------------------: |
| validate-encode |        256 |                2672.3 → 5279.0 |            +97.5% |                    -56.5% |                       14.6 → 8.7 |                     73.2 → 64.4 |
| insert          |        256 |                  254.8 → 312.8 |            +22.8% |                    -26.2% |                      29.2 → 12.6 |                    108.3 → 76.3 |
| update          |        256 |                  325.5 → 511.9 |            +57.2% |                    -32.0% |                      39.1 → 12.8 |                    127.7 → 77.0 |
| indexed-update  |        256 |                  240.4 → 398.0 |            +65.6% |                    -28.5% |                      56.3 → 17.0 |                    148.3 → 81.0 |
| batch-20        |        256 |                 699.4 → 1174.5 |            +67.9% |                    -50.4% |                      94.9 → 16.4 |                    234.0 → 87.6 |
| validate-encode |      32768 |                3101.1 → 5612.7 |            +81.0% |                    -57.4% |                      39.3 → 15.8 |                    233.6 → 89.1 |
| insert          |      32768 |                  339.9 → 362.0 |             +6.5% |                    -28.2% |                      72.7 → 15.4 |                    234.4 → 92.7 |
| update          |      32768 |                  347.6 → 479.9 |            +38.1% |                    -34.3% |                      75.4 → 16.5 |                    241.6 → 96.4 |
| indexed-update  |      32768 |                  121.7 → 370.9 |           +204.8% |                    -26.2% |                      76.5 → 15.6 |                    240.9 → 96.8 |
| batch-20        |      32768 |                  266.8 → 672.9 |           +152.2% |                    -51.8% |                      58.4 → 39.0 |                   260.8 → 150.7 |
| validate-encode |     262144 |                  487.8 → 770.5 |            +58.0% |                    -16.6% |                      45.7 → 46.8 |                   283.6 → 200.9 |
| insert          |     262144 |                  104.8 → 132.3 |            +26.3% |                    -28.7% |                      56.3 → 35.1 |                   288.5 → 221.4 |
| update          |     262144 |                    87.3 → 72.0 |            -17.5% |                    -35.8% |                      61.1 → 28.7 |                   335.2 → 254.0 |
| indexed-update  |     262144 |                    77.3 → 72.2 |             -6.5% |                    -11.6% |                      64.8 → 41.9 |                   333.8 → 270.5 |
| batch-20        |     262144 |                  111.6 → 190.0 |            +70.3% |                    -49.2% |                      86.6 → 47.9 |                   543.1 → 379.6 |

Latency below is milliseconds per operation (twenty documents for a batch). Event-loop delay is measured using a 1 ms timer histogram, with a scheduled yield between operations.

| Workload        | Text bytes | p50 baseline → current | p95 baseline → current | p99 baseline → current | Event-loop p99 baseline → current |
| --------------- | ---------: | ---------------------: | ---------------------: | ---------------------: | --------------------------------: |
| validate-encode |        256 |          0.259 → 0.121 |          0.526 → 0.259 |          0.747 → 0.618 |                     2.703 → 2.304 |
| insert          |        256 |          3.501 → 2.985 |          5.281 → 4.445 |          5.873 → 5.011 |                     6.476 → 5.403 |
| update          |        256 |          2.847 → 1.684 |          3.729 → 2.679 |          3.824 → 3.676 |                     4.944 → 3.553 |
| indexed-update  |        256 |          3.448 → 2.343 |          6.114 → 3.182 |          7.808 → 3.690 |                     7.889 → 3.740 |
| batch-20        |        256 |        26.772 → 16.518 |        34.487 → 25.559 |        38.386 → 27.470 |                   38.437 → 27.542 |
| validate-encode |      32768 |          0.268 → 0.133 |          0.440 → 0.303 |          0.735 → 0.396 |                     2.116 → 2.572 |
| insert          |      32768 |          2.708 → 2.467 |          3.656 → 3.894 |          3.875 → 4.644 |                     6.078 → 4.694 |
| update          |      32768 |          2.629 → 1.897 |          3.739 → 2.646 |          4.139 → 3.290 |                     6.988 → 3.717 |
| indexed-update  |      32768 |          7.778 → 2.482 |         10.751 → 3.315 |         10.973 → 3.894 |                    12.403 → 3.938 |
| batch-20        |      32768 |        74.728 → 22.647 |        83.578 → 45.879 |        85.024 → 49.492 |                   85.918 → 52.134 |
| validate-encode |     262144 |          1.794 → 1.222 |          2.446 → 1.569 |          2.918 → 2.077 |                     8.716 → 4.661 |
| insert          |     262144 |          8.762 → 6.971 |         11.956 → 8.757 |        12.172 → 10.563 |                   16.286 → 14.393 |
| update          |     262144 |        10.497 → 10.652 |        14.129 → 18.873 |        16.235 → 53.768 |                   19.956 → 61.014 |
| indexed-update  |     262144 |        11.604 → 12.242 |        15.301 → 16.763 |        18.645 → 21.262 |                   22.413 → 25.756 |
| batch-20        |     262144 |      173.072 → 100.992 |      202.479 → 121.623 |      208.386 → 139.698 |                 211.812 → 140.378 |

The existing validation microbenchmark also ran with 1,000 warmup iterations and seven samples of 500 iterations. It reports the median sample mean per-document milliseconds, not individual-operation percentiles:

| Validation/encoding | Baseline ms | Current ms | Change |
| ------------------- | ----------: | ---------: | -----: |
| small-scalars       |      0.0077 |     0.0037 | -51.4% |
| declared-json-32k   |      0.2315 |     0.1432 | -38.1% |
| additional-json-32k |      0.2311 |     0.2466 |  +6.7% |

Inspector allocation sampling uses 32 KiB samples and includes objects collected by major and minor GC. Allocated bytes are statistical estimates of allocation volume, not retained memory. RSS and sampled peaks depend on GC and case ordering; the artifact includes after-GC and external memory to avoid presenting heap alone as total consumption. Some tail and event-loop results can regress even when throughput improves. These are one local run per implementation, without confidence intervals; instrumentation overhead and host scheduling affect the numbers. No aggregate average or universal speedup is claimed.

Reproduce after building the baseline Core at `a016c22` and current packages. The baseline must resolve the same unchanged storage dependency. Run sequentially without test/build workers:

```powershell
$env:BENCH_ITERATIONS = '100'
$env:BENCH_LABEL = 'a016c22'
$env:BENCH_CORE_PATH = '.cache/review-core/dist/index.js'
node --expose-gc --cpu-prof benchmarks/document-paths.mjs
$env:BENCH_LABEL = 'current'
$env:BENCH_CORE_PATH = 'packages/core/dist/index.js'
node --expose-gc --cpu-prof benchmarks/document-paths.mjs
$env:BASELINE_CORE_PATH = '.cache/review-core/dist/index.js'
$env:BENCH_ITERATIONS = '500'
$env:BENCH_REPEATS = '7'
node --expose-gc benchmarks/document-validation.mjs
```

## Remaining limits

The final run still contains regressions: 256 KiB point updates were 17.5% slower and indexed updates 6.5% slower by throughput. The standalone additional-JSON microbenchmark was 6.7% slower, despite gains in the broader workload matrix. Some p95/p99 and event-loop results also worsened. Allocation reductions do not prove a universal CPU improvement. These observations are retained in the artifact and need repeated, workload-specific measurements before capacity decisions.

The benchmark uses Memory storage on Windows. It does not measure live AWS latency, durable-disk throughput, long-run GC behavior or production capacity. Live S3 tests remain opt-in; Windows cannot execute the existing POSIX signal scenarios. Working estimation and property enumeration cannot enforce a hard process RSS ceiling. Very large permitted synchronous values can still occupy the event loop.

Deep and conservatively near-limit documents intentionally retain the iterative serializer. Public `validateDocument()` followed by public `encodeDocument()` still rechecks mutable results; removing that check would invalidate the security contract. Stored JSON decoding for conflict, index and durability work remains where required by the existing architecture. This change does not introduce a parsed-document cache or relax schema, isolation or integrity checks.

See the original Changeset (consumed during release), [benchmark runner](../../benchmarks/document-paths.mjs) and [document admission contract](../orm/document-validation-specification.md).
