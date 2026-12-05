<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Batch mutation performance

The mutations suite compares native and per-record operations, including selector and transaction costs. A chunked mutation has independent commits and is not equivalent to one atomic transaction. Keep batch size, affected count, payload, indexes, driver and returning policy in the workload metadata. Missing values in old records mean unmeasured, never zero.

[Evidence or reproducible implementation](../../benchmarks/mutations.mjs). See [benchmark methodology](methodology.md), [structured evidence](../../website-context/benchmark-evidence.json) and [archive inventory](benchmark-inventory.json).
