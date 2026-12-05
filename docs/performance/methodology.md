<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Benchmark methodology

Build first, use the benchmark runner and retain raw JSON including failures. Record commit and dirty state, runtime, OS/CPU/memory, driver/transport, dataset, payload, query semantics, repetitions, warmup, cache definition and comparator. Never reconstruct absent metadata as fact. Results from a dirty tree describe that measured snapshot, not the clean commit alone.

Speedup is baseline latency divided by measured latency. Latency/read reduction is (baseline minus measured) / baseline × 100. Negative reductions are regressions and remain visible. Three/five-sample p95/p99 are coarse observed order statistics, not reliable capacity estimates. CPU time, sampled RSS/heap and accounted working bytes answer different questions.

Memory, local Disk, in-process SDK fixtures, HTTP emulators and real AWS are separate evidence classes. Real S3 uses explicit test configuration and authorization. This documentation task reads existing evidence and runs no paid cloud benchmarks. The generated benchmark inventory retains every recorded file and source metadata; unstructured historical files remain linked without invented fields.
