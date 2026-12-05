<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Memory consumption

At 10K Memory records, recorded covering streaming context peak was 1,934,414 bytes and the separate high-cardinality hash workload used 8,532,890 bytes. Their grouping cardinalities differ; this is not a pure operator-only comparison. Global accumulator state and ordered active-group state do not retain all rows, apart from distinct sets. Context peaks include bounded index caches, overlays and buffers. Sampled RSS/heap can miss short peaks and resource reservations are not a hard V8 cap.

[Evidence or reproducible implementation](../../benchmarks/results/aggregates-2026-12-03.json). See [benchmark methodology](methodology.md), [structured evidence](../../website-context/benchmark-evidence.json) and [archive inventory](benchmark-inventory.json).
