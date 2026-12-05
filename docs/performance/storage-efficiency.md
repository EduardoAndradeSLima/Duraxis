<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Storage operation efficiency

The 1K grouped aggregate workloads reduced logical GETs from 1,067 to 60 (94.38%) on Memory, Disk and the in-process S3 SDK fixture. Every document GET was eliminated for the covered data. Driver-internal requests, retries, physical envelopes and network bytes differ from logical reads and payload bytes. No AWS billing reduction follows directly from those counts.

[Evidence or reproducible implementation](../../benchmarks/results/aggregates-2026-12-03.json). See [benchmark methodology](methodology.md), [structured evidence](../../website-context/benchmark-evidence.json) and [archive inventory](benchmark-inventory.json).
