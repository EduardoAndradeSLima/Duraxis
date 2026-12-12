<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Storage contract

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Give the engine a reliable conditional object primitive.

## Decision and implementation

StorageDriver returns isolated byte arrays with opaque versions. Conditional put/delete results distinguish known conflict from unknown mutation outcome. Core requires verified bounded reads; optional iteration, ownership and metrics extend the interface.

## Correctness, failure and cost

A version must identify the actual current object across replacement and recreation. Every cooperating writer obeys the conditions. False capability claims or external unconditional writes invalidate the model. Listing order and cancellation are tested by conformance suites.

## Implementation evidence

- [Source](../../packages/storage/src/contracts/storage-driver.interface.ts)
- [Tests](../../packages/storage-testkit/src/storage-conformance.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)

## Storage and publication boundary

Core builds a database out of versioned object reads and conditional mutations rather than relying on a driver's internal layout. Immutable document, index and commit objects become visible when the authoritative control head is conditionally advanced. A snapshot retains references to the roots it observed; the physical objects must remain available while those references are in use.

Memory is process-local, Disk maintains a journal and exclusive ownership, and S3 uses conditional object operations. Their operational and durability boundaries differ even though they implement the shared contract. Known precondition failure can be handled differently from an uncertain mutation response, where publication must be reconciled. Object-size limits, cancellation and checksums protect execution but do not authenticate an untrusted writer. See [physical formats](physical-formats.md), [transaction lifecycle](transaction-engine.md) and each [storage driver](../storage/README.md).

The Cost-Based Optimizer uses optional `costProfile`, `authenticatedRanges`, `getRange()` and
`hasCached()` capabilities. Existing drivers need none of these additions to retain complete-read
compatibility. Advertise authenticated ranges only when the adapter performs native bounded
physical reads and verifies selected digests, offsets, lengths, namespace and immutable version.
`getRange()` addresses logical payload bytes; adapters translate their physical envelopes.

A range requires either one complete returned-range SHA-256 commitment or ordered selected
segment commitments within a coalesced range. Gaps remain opaque and are never decoded.
Responses include logical offset/size, opaque version and actual physical bytes consumed.
Disk uses no-follow positioned file reads with protected header/journal and inode checks; S3
uses one contiguous Range GET with exact 206/content-range validation and optional If-Match;
Memory copies only selected bytes. No adapter implements a range by first calling complete get.
Core independently binds the directory and fields to immutable B+Tree references and rejects
version changes. Operation ownership, snapshot caches and query accounting preserve the
capability without caching partial buffers as complete objects. See
[record compatibility](physical-formats.md) and [query controls](../queries/optimization.md).

Optional `physicalRequests` metadata distinguishes native attempts from logical reads; successful
S3 reads include consumed bytes from earlier retry attempts. `maxReadAttempts` permits conservative
analysis admission across retries. Snapshot caches report zero native requests/bytes for complete
verified hits. Driver/provider telemetry is needed for terminal failures and total transport scope.
