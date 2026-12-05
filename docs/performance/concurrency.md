<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Concurrent transaction performance

Concurrency baseline and security-hardening scripts exercise optimistic/pessimistic work, independent writers, conflicts and locks. Include conflict/retry counts and transaction semantics when interpreting throughput. Semantics tests with a loopback SDK transport are evidence of coordination behavior, not AWS throughput. Run an explicitly authorized live experiment before making claims about network latency or provider request cost.

[Evidence or reproducible implementation](../../scripts/stress/concurrency-baseline.mjs). See [benchmark methodology](methodology.md), [structured evidence](../../website-context/benchmark-evidence.json) and [archive inventory](benchmark-inventory.json).
