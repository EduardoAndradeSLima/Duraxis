<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Observability

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

EXPLAIN reports indexes, coverage, aggregate/distinct strategy, boundary optimization, sorting and materialization. QueryExecutorOptions.onMetrics records actual context counters after cleanup: entries/nodes, documents, logical reads/bytes, input/output rows, groups, duration and peak accounted memory. Database/driver metrics expose mutations, concurrency and storage work. Local active-context gauges are not a global ownership census. Driver-internal retries/wire bytes need transport-level instrumentation; do not equate logical reads with AWS bills.

## Compare plan and execution

Start with `await database.explain(query)` to inspect selected indexes and whether document retrieval is required. Then execute with an `onMetrics` callback to capture actual work:

```ts
const rows = await database.aggregateAll(query, {
  onMetrics: (metrics) => console.log(metrics.documentsRetrieved, metrics.peakWorkingBytes),
});
```

Confirm metric field names against the installed [Core API](../reference/core-api.md). The [analytics fixture](../examples/analytics.ts) verifies `documentsRetrieved` directly: its covered count reads zero documents and its body count reads three for the seeded data. Compare equivalent workloads, sample duration and errors, and instrument transport-level S3 usage separately. A plan is an expectation, not evidence of how many remote requests were billed.
