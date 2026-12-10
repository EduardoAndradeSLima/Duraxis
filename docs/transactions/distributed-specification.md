<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Distributed record transactions

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Optimistic transactions remain the default. Core, ORM and NestJS support pessimistic write transactions with automatic record locking:

```ts
await database.transaction(
  async (tx) => {
    const account = await tx.getDocument("accounts", 42);
    if (!account || typeof account.balance !== "number") throw new Error("Account missing");
    await tx.updateDocument("accounts", 42, { balance: account.balance - 10 });
  },
  { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, timeout: 5000 },
);
```

Database and ORM options accept `transactions` defaults. Per-call options override defined defaults. `orm.transaction(callback, options)` forwards the same concurrency and locking options. NestJS supports `@Transactional({ concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, lockTimeout: 5000 })`; injected repositories and QueryBuilder chains use the physical transaction. Ancestor identities prevent a `REQUIRES_NEW` transaction from waiting on its suspended parent.

## Snapshot and ownership semantics

A pessimistic context starts without a protected snapshot. Its first point access acquires an exclusive identity lock and a transaction lease through Control Head CAS, then captures the associated committed generation. Existing and missing primary identities are lockable. No record IDs need to be declared before the callback. Mutable Date keys are copied before asynchronous work begins.

Additional locks are acquired dynamically. Fixed snapshot transactions retain their application snapshot and validate the new target plus previous dependencies. Compatible unrelated commits are allowed. `snapshotAdvancement: true` permits advancement after validation of the existing read and write sets. Advancement fails around observed predicates, incompatible catalog changes, pending reads or active query contexts. Missing observations conservatively conflict with a changed generation, including delete/reinsert ABA cases. Pending writes remain visible within the transaction.

The authoritative control envelope separates control revisions from data generations and points to immutable B+tree lock and lease tables. One lease and monotonically allocated fencing priority cover all records in a physical transaction. Every publication preserves control roots and validates ownership against its final expected CAS version. Expanded FK/CASCADE/SET_NULL writes and optimistic writers respect active record ownership. Reserved internal record keys cannot be modified through raw Core writes.

Data publication and terminal lease revocation share one CAS. Read-only unlocks preserve the data generation and cursors. Known CAS failures retry bounded preparation without rerunning application callbacks. Prepared data/index objects are reused when only the control state changed. An uncertain acquisition is reconciled before access. If its lease is absent during rollback, a terminal receipt and a new control revision fence any delayed grant using the old CAS token. Unknown commit outcomes remain unknown until resolved through `getCommitStatus` or `resolveCommitOutcome`; pending ownership is not blindly rolled back after an unknown commit.

### Ownership and fencing

```mermaid
sequenceDiagram
  participant T as Transaction
  participant H as Control head
  participant W as Competing writer
  T->>H: CAS acquire record ownership and lease
  H-->>T: Lease and fencing priority
  W->>H: Request conflicting ownership
  H-->>W: Wait, fail, or skip according to policy
  T->>H: CAS publish and revoke lease
  Note over H,W: Expiry recovery requires an explicit clock-skew assumption
```

Ownership protects record identities, not arbitrary key ranges. A stale or revoked owner cannot publish successfully under the protocol; all participants must use conditional operations.

## Queries and contention

Repository `findById`, `findOne`, `find`, QueryBuilder and Core logical queries support explicit transaction-only locks:

```ts
await orm.transaction(async (manager) => {
  const accounts = manager.getRepository(Account);
  const selected = await accounts
    .createQueryBuilder()
    .where("active", "eq", true)
    .setLock("pessimistic_write")
    .setOnLocked("skip_locked")
    .limit(100)
    .getMany();
});
```

Explicit locks also work in optimistic transactions. Standalone explicit locking reads are rejected because releasing a lock before subsequent application updates would not protect those updates. `transaction.lockRecord(collection, id, options)` supports point locking, including absence. Point locking rejects SKIP_LOCKED, which requires selection semantics.

Selectors discover identities provisionally, acquire them in deterministic batches of at most 32, and revalidate membership from the protected snapshot. Provisional values never reach the application. WAIT uses bounded backoff with jitter and stable Wait-Die priorities; NOWAIT fails immediately; SKIP_LOCKED excludes contended candidates before applying ordering, limits and pagination. Locks protect returned record identities, not arbitrary ranges or future insertions. Predicate dependencies conservatively reject concurrent data-generation changes when necessary.

Requested relation loading uses the transaction's protected query paths and shares its budgets. Relationships are not traversed unless requested. Query iterators and captured Nest contexts cannot expose rows after transaction completion. Custom Core query operators and administrative schema mutation are not available through the lazy pessimistic facade; supported logical queries, point operations, insert/upsert, and metadata access use the integrated protocol. Administrative schema APIs use their existing optimistic maintenance path and reject conflicting active ownership.

## Leases, recovery and resource limits

Leases renew every 20 seconds for the transaction, regardless of its number of locks. Renewal never shortens the current expiry and is drained before commit. A revoked or fenced owner cannot publish or renew. An already expired lease cannot start a new publication or renewal; an in-flight conditional publication races revocation at the same authoritative CAS. Wait-Die failures and uncertain acquisitions abort the physical context even if the callback catches the operation error.

Expiry recovery is disabled unless `recoveryClockSkewMs` explicitly supplies an operator clock-skew assumption. Expiry alone never grants ownership: the same authoritative CAS revokes the previous lease and grants the new fence. Recovery needs no background coordinator. All cooperating writers must use the same conditional protocol.

`resources.maxTransactionLocks` defaults to 1024, `maxSelectionCandidates` to 4096, and pending lock requests use `maxQueuedOperations`. Exceeding a limit fails explicitly. Immutable ownership-node caches are bounded by 256 nodes and 4 MiB. A transaction additionally shares a verified immutable-byte cache of at most 512 entries and 4 MiB across point readers and query contexts. Cached copies participate in pending-operation and working-memory admission; mutable control heads are never cached. Lazy control I/O participates in pending-operation and memory admission, cancellation, shutdown and configured transaction/snapshot deadlines. Final publication protects an uncertain mutation; a known-negative CAS resumes cancellation and deadline enforcement before retrying preparation.

`database.cleanupOwnership({ limit, afterLock, afterLease, signal })` incrementally removes revoked locks and terminal leases through CAS. Each page examines at most 512 entries per table. Lease reference counts prevent removal while lock entries still refer to them. Outcome receipts remain for at least 24 hours after lease expiry. Entries created before reference counting are reclaimed only when their safety can be established. Cleanup does not change the data generation or remove active ownership.

Concurrency metrics expose numeric counters and local active-context gauges alongside storage metrics. They contain no record identifiers or application data. Active gauges describe this database instance's contexts; they are not an authoritative global ownership census.

## Operational and trust boundaries

Stable V1 Control Heads use a distinct stable identity and require every control/outcome root field. Beta data-only heads and prior envelopes are rejected without conversion or publication. Stale CAS tokens cannot overwrite newer control revisions. Checksums, namespace-bound references, strict entry codecs and immutable-node hashes detect malformed metadata and corruption. Checksums are not authentication, and namespaces are not authorization. Writers with arbitrary S3 object-write access are trusted protocol participants.

S3 SDK requests have a cancellable 10-second deadline, including response-body consumption. `S3StorageDriverOptions.requestTimeoutMs` configures a value from 1 to 300000 milliseconds. Mutations that time out remain unknown and are never automatically replayed. These deadlines bound I/O waits independently of lock contention timeouts.

S3 clients require read and conditional-put permissions for their configured prefix (including HEAD reads). Listing and deletion should be restricted separately. Checkpoint publishers preserve ownership and reject active leases. Reachability scanning includes control roots. Destructive shared-storage garbage collection remains disabled until distributed snapshot reachability is established; logical ownership cleanup does not delete immutable S3 objects.

Validation includes independent S3StorageDriver instances, lost-response injection and independent processes using the real SDK HTTP stack against a conditional loopback transport. FakeS3 request/CPU measurements are not AWS latency or throughput claims. Live AWS validation uses the existing opt-in integration configuration.

## Schema changes

Schema-only transactions may rebase onto newer committed records when their catalog and observed dependencies are unchanged. Commit preparation streams validation against that newer view before publishing. Transactions with record-dependent schema transformations conflict instead of replaying their work. Stale document writers conflict after a catalog change, including after a failed publication CAS. Schema, transformed data and migration metadata share one atomic control-head publication. See [document validation](../orm/document-validation-specification.md) for admission and resource behavior.

## Outcome evidence and reclamation boundaries

The authoritative control head now contains a durable COW outcome index root. Successful data
publication, terminal ownership revocation and committed evidence share the same CAS version.
History checkpoints preserve that root, and ownership cleanup transfers terminal evidence before
removing receipts in the same atomic publication. Durable indexed evidence has no automatic
expiry. An unavailable or expired transient receipt never proves rollback.

Local operation access checks monotonic lifetime in addition to timer cancellation, including
cached reads. This does not implement distributed snapshot pinning or preparation protection.
Prepared data/index references can be reused across control-only retries; a future reclamation
protocol must protect or fence all such references and every metadata publisher. Destructive
shared-storage GC remains unsupported. The physical S3 inventory optimization is dry-run-only.
The [stability contract](../reference/stability.md) separates supported transaction behavior, experimental shared-engine operation and future distributed reclamation.
