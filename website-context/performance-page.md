<p align="center">
  <img src="../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Performance evidence

# Make storage work visible

Define covering indexes to enable eligible queries to recover values without document GETs. In the recorded 10K Memory grouped COUNT/SUM workload, logical GETs fell from 10,664 to 486 and document GETs from 10,000 to zero. Native streaming p50 was 407.57 ms versus 509.77 ms for application grouping, over three repetitions on a shared Linux host.

The same archive separates local Disk and in-process S3 SDK-fixture measurements. A fixture exercises engine/driver logic but does not measure AWS HTTP middleware, network latency or bills. Join evidence retains cases where read counts improved while latency did not. No universal speedup or capacity promise follows from these results.

Use [benchmark-evidence.json](benchmark-evidence.json) for exact calculations and approved public statements. Explore [methodology](../docs/performance/methodology.md), [raw inventory](../docs/performance/benchmark-inventory.json), [memory](../docs/performance/memory.md) and [join trade-offs](../docs/performance/joins.md). Asset: performance-visual. CTA: **Read the evidence**.
