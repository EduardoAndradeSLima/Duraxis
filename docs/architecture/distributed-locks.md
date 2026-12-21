<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Distributed record locks

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Protect dynamically discovered identities across cooperating writers.

## Decision and implementation

RecordLockManager uses control-head ownership tables and one lease/fencing priority per physical transaction. Automatic pessimistic reads/writes and explicit selection locks validate membership against the protected snapshot.

## Correctness, failure and cost

Wait-Die prevents unbounded cyclic waits, NOWAIT fails and SKIP_LOCKED excludes contended selection candidates. Locks do not protect arbitrary predicate ranges. Reserved metadata and publication checks prevent protocol participants from bypassing ownership through ordinary data writes.

## Implementation evidence

- [Source](../../packages/core/src/concurrency/record-lock-manager.ts)
- [Tests](../../packages/core/src/__test__/transactions/ownership-tables.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)

## Ownership lifecycle

A physical transaction obtains a lease and a fencing priority, then registers record ownership in immutable tables reachable from the Control Head. Acquisition and renewal use conditional publication, so competing writers agree on the active control roots. Automatic pessimistic operations acquire identities before dependent work; explicit point locks can also protect an identity that is absent. Selection locking can skip contended rows, while point locking cannot use SKIP_LOCKED.

Before publishing data, the transaction validates its ownership against the current control state. A stale or revoked owner cannot rely on a formerly held lock: fencing and final publication checks are part of the same coordination model. Terminal revocation and data publication must preserve both data and control roots. Recovery uses an explicit clock-skew assumption and conditional operations; wall-clock lease expiry by itself does not grant ownership. WAIT uses Wait-Die and bounded waiting, NOWAIT fails promptly, and SKIP_LOCKED changes selection results. Locks cover identities, not future rows matching a predicate. The [coordination specification](../transactions/distributed-specification.md) describes renewal, recovery races and the safety limits in detail.
