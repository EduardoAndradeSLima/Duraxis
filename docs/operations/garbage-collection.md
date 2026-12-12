<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Safe reclamation

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Local exclusive maintenance can use GarbageCollector and reachability traversal under its documented controls. Shared S3 destructive reclamation remains unsupported until remote snapshot and preparation reachability protection is established. Inventory entries are unverified physical facts. Preserve control/outcome roots during checkpoints and retain data needed by captured snapshots. cleanupOwnership removes logical terminal locks/leases and differs from physical object deletion. See [GC architecture](../architecture/garbage-collection.md).

## Decide whether reclamation is safe

For an exclusively owned local database, establish the maintenance window and retained snapshots before using the supported collector and reachability controls. Run inventory and verification first, preserve the current roots and outcome evidence, and review failures before resuming application traffic. A list of unreferenced-looking objects is not sufficient evidence while snapshots or in-progress preparation can still reference them.

Do not perform destructive shared S3 reclamation with the current implementation. A lifecycle rule that removes objects by age can violate the same reachability requirement; exclude every database-managed namespace, claim and outcome object from age-based expiration. No supported S3 lifecycle policy authorizes deleting these objects. Logical `cleanupOwnership` removes eligible terminal lock/lease metadata, not physical database objects.
