<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Index performance

B+Tree and security-hardening workloads measure index operations, while joins and aggregation report actual index-page reads or context node visits. These are different counters and should not be pooled. Composite covering keys can eliminate document retrieval but add index width and write work. MIN/MAX boundary examples used four total logical GETs in the recorded aggregate workloads; this is dataset-specific evidence, not constant service cost.

[Evidence or reproducible implementation](../../benchmarks/aggregates.mjs). See [benchmark methodology](methodology.md), [structured evidence](../../website-context/benchmark-evidence.json) and [archive inventory](benchmark-inventory.json).
