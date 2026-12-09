<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Query optimization

## Configuration

Enable the Cost-Based Optimizer through the existing database options. The same options pass
through shared configuration, ORM, NestJS connections and CLI configuration resolution. Queries
and transactions share one optimizer service. Rule-Based planning remains the default.

```typescript
const database = new DuraxisDatabase({
  storage,
  recordFormat: "segmented", // optional V1 document encoding; see compatibility below
  optimizer: { strategy: "cost-based" },
});
```

`select()` defines the logical result. Duraxis automatically chooses the most advantageous
physical retrieval strategy according to storage characteristics, required fields, available
indexes and estimated execution cost. Without a projection, complete entities and existing
relationship hydration remain available. Saving a projected entity preserves unselected values
through the existing ORM merge semantics.

Official Memory, Disk and S3 drivers advertise their cost profile. `storageProfile: "auto"` is
the default; explicit `memory`, `disk`, `s3` or custom coefficients override it. An older custom
driver continues with complete reads and conservative Disk coefficients unless configured.
Relative cost units are not predicted milliseconds. Objectives are `balanced`, `latency`,
`throughput`, `memory` and `monetary-cost`. Monetary scoring requires explicit request price,
transfer price and positive `monetaryUnitUsd`; no provider prices are assumed.

## Adaptive materialization

Eligible explicit entity projections and relational queries can use values directly from an
index. Qualified relational relationship projections can also use covering target indexes.
Entity relationship bindings retain complete targets to preserve graph hydration and raw row contracts. Coverage proves every filtering, ordering,
JOIN, grouping and result field is available and every relevant row is represented. Sparse
indexes and ambiguous legacy string encodings retain validation and document fallbacks.

Late materialization uses eligible index values before retrieving remaining document fields for
both JSON and segmented records. Writer configuration does not prove the encoding of existing
records. Planning conservatively ranks unknown encodings with complete-read costs, including
JOIN targets; complete covering indexes retain index-only execution.

For segmented records, execution compares complete reads with authenticated directory and
field ranges. It considers dependent request count, physical envelope bytes, field sizes,
verification/decoding work, memory, complete-object and directory cache state, and configured
prices. Large fields that are not needed can be left in storage. Extra requests can make one
complete small record cheaper. Adjacent ranges coalesce only when the gap costs less than
another request. `maxRanges` is a feasibility limit after physical discovery; planning does not
assume that fragmented fields coalesce to meet it. A fetched directory is a sunk cost when
comparing the remaining selective and complete alternatives. Values already supplied by a
secondary index need not be retrieved twice.

`optimizer.materialization` optionally accepts `strategy: "adaptive"` (default) or
`"full-document"`, `maxRanges` (default 8, maximum 64), and `directoryCacheBytes` (default 1 MiB).
The directory cache is bounded, immutable-reference/version-bound and resource accounted.
Partial buffers never enter a complete-record cache. Strict projection is unavailable and its
configuration is rejected explicitly. Projection is a logical contract, not a promise that every
query will transfer fewer bytes.

`minimumImprovement` defaults to 0.1. Alternative access plans must improve the baseline by a
confidence-adjusted threshold. Complete/selective comparisons also require meaningful savings.
Primary, unique and proven-empty paths avoid enumeration; projected direct lookups still adapt
materialization. Planning stays synchronous and performs no storage I/O. A bounded plan cache
has not been introduced: direct-path work is bypassed and retaining plans has no demonstrated
benefit for the measured workloads.

## Statistics lifecycle

Cost-based and shadow configurations automatically queue bounded sampling when statistics are
missing, old, uncertain or sufficiently changed. Work starts outside planning when the database
is idle, one refresh globally and one analysis per collection. Default budgets are 64 random
samples, 8 MiB physical reads, 128 data-read attempts, 250 ms and 8 MiB working memory.
Attempts are rate limited to once per collection per minute; age refresh defaults to five minutes
and relevant mutation fraction to 0.2. All limits are configurable in `optimizer.statistics`.
Busy applications can schedule explicit analysis during maintenance windows; queries continue
with deterministic Rule-Based fallback until useful estimates are available.

```typescript
const statistics = await database.analyze("items", {
  mode: "sample",
  maxRecords: 128,
  maxBytes: 8 * 1024 * 1024,
  maxStorageRequests: 256,
  maxDurationMs: 500,
  maxWorkingBytes: 8 * 1024 * 1024,
  signal,
});
```

Sampling selects random B+Tree branches and entries with inverse-probability weights, rather
than taking an ordered prefix. Sampling is with replacement. `sampleSize` counts observed
draws, `recordCountExact` is false, and confidence reflects effective weighted sample size.
A read/time budget can retain completed samples and reports `samplingStopped`. Corruption and
caller cancellation fail. Default `mode: "full"` retains bounded complete-scan semantics:
overflow fails without installing incomplete statistics. Full scans report exact captured counts.

Successful relevant commits reduce confidence and widen bounds only from an exact base count
with compatible schema, snapshot and known mutation history. Sampled point estimates never
provide deterministic bounds. Unknown history and incompatible snapshots clear bounds. Updates
count as
possible inserts conservatively because maintenance adds no record reads. Unrelated collection
writes retain compatible statistics. Schema changes remove the affected summaries and their
resource reservations; analysis interrupted by a commit cannot reinstall an older summary.
JOIN targets and materialization hints use only schema- and snapshot-compatible statistics
with sufficient effective confidence; unknown mutation history uses heuristic estimates. Schema signatures include index definitions. Unobserved
remote generations reduce confidence and stop counts being described as exact. Rolled-back,
failed and uncommitted writes never update committed summaries. Estimates never eliminate rows
or prove coverage. `setQueryStatistics()` admits bounded, validated external estimates.

Versioned summaries persist by default for cost-based/shadow configurations in a separate
namespace advisory cache. Persistence is amortized after analysis, with no extra remote write
per record mutation. Persisted summaries omit scalar frequencies and hash schema signatures.
Missing, damaged or incompatible caches degrade safely; ordinary record integrity failures
remain fatal. Reopen restores the analyzed and observed generations, base confidence and
exactness, timestamp, revision and accumulated mutation counters. Effective confidence applies
mutation, age and unknown-history penalties once; refresh decisions use that effective state.
Incomplete or incompatible advisory caches are discarded and become eligible for regeneration.
Automatic refresh can replace them.
Set `statistics: { autoAnalyze: false, persist: false }` for externally managed statistics.
Administrative in-memory analysis results can contain scalar frequencies; avoid logging them.
`getOptimizerMaintenanceStatus()` exposes pending work and the last maintenance failure.

## Eligibility and diagnostics

Cost-based access ranking supports cursor continuation, existing batched index joins, entity
projections, pending document writes/deletes and mandatory `require-index` constraints. Join
costs include driving rows, target cardinality, fan-out, bounded lookup-cache reuse, target
materialization and intermediate memory. Join order and algorithms remain unchanged.
Protected mutation selection, locking and transaction-local schema changes retain deterministic
Rule-Based access. Missing/incompatible or low-confidence statistics and planning budget limits
also fall back. No execution error restarts an iterator or silently changes plans.

```typescript
const explanation = await database.explain(query);
console.log(explanation.optimizer, explanation.planningDurationMs);
```

EXPLAIN reports requested/effective access optimizer, selected and rejected candidates, estimates,
confidence, savings and fallback reasons. `materializationEstimate` includes per-alias field
requirements and the conservative complete-read alternative when encoding is unknown. `adaptive`
means the immutable record sizes and current cache state decide during execution. These are cold-directory
estimates, not measurements; mixed-format snapshots can choose differently for each record.

Execution `onMetrics` reports complete/projected reads, index-only execution, combined
materialization, directory reads/hits, range requests, actual physical bytes, physical data-read attempts, coalesced gap bytes,
fields decoded, planning duration and the last materialization reason. Complete-read counters
count logical materialization attempts; projected reads count completed selective materializations.
`materializationFallbacks` counts only selective discovery abandoned for a complete read, including
range infeasibility or an economic decision after directory discovery. Normal JSON, full-entity,
policy, driver-capability and complete-cache reads are not fallbacks. Directory I/O incurred
before a fallback remains in physical counters. Integrity errors never retry another strategy.
Database metrics report statistics refresh count, failures and elapsed maintenance time. Physical bytes on official
drivers include their envelopes; custom drivers without physical counters report payload bytes.
Snapshot/control acquisition is outside per-query-context counters. `storageReads` counts logical
read calls; `physicalStorageRequests` uses native attempt metadata, including successful S3 retries.
Without that optional metadata it reports logical calls. S3 advertises `maxReadAttempts` so bounded
analysis reserves enough request/byte budget before starting a potentially retried read. Successful
read byte counters include earlier partial retry bodies. Compare equivalent scopes.
Never infer physical savings from the size of returned JavaScript objects.

## Compatibility and operations

JSON is the default; `recordFormat: "segmented"` selects the optional segmented document
encoding for that writer. All manifests remain format 1, and existing JSON and segmented
records coexist. Reads identify encoding through immutable references and physical records.
Older runtimes may open and mutate a namespace before rejecting an unsupported segmented
reference. Deploy compatible readers, writers and administrative tools; see
[compatibility](../reference/compatibility.md). Storage envelopes, B+Tree pages and commit
records retain their existing identities. Adaptive materialization is an internal query
execution capability and validates each record independently of the manifest version.
Planner estimates may consider selective retrieval in mixed snapshots; execution uses complete
verification for JSON records and selects physical field reads only for eligible segmented references.

`convertRecords(collection, { after, maxRecords, maxBytes, signal })` atomically rewrites one
bounded batch without changing values, defaults or generated timestamps. Persist the returned
`continuation` only after success and resume until it is null. Concurrent changes use ordinary
transaction validation; a failed batch publishes nothing. New writes use the writer’s configured encoding. Conversion
can be interrupted between batches; no automatic destructive migration occurs.

Checkpoint, integrity verification and supported GC follow immutable references as before.
Closed Disk backups include segmented objects and separate statistics cache. S3 offline
reconstruction can omit the advisory cache and refresh it later. Rollback to an older Core
requires logical export/reconstruction into a fresh namespace with JSON writes, or restoring
a verified backup without segmented records. Do not edit the manifest version or reuse an old runtime in
place. Follow the existing storage ownership, recovery and backup procedures.

See [physical formats](../architecture/physical-formats.md),
[planner architecture](../architecture/query-planner.md) and
[storage efficiency](../performance/storage-efficiency.md).
