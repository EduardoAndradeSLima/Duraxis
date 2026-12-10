<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Maintenance

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Schedule integrity/history checks, checkpointing and local garbage collection around the chosen ownership model. verifyHistoryPage bounds each verification page; its continuation is not an authenticated completeness proof. Concurrent maintenance can invalidate references, so use a stable administrative window for whole-history verification. Logical cleanupOwnership pages remove safe terminal metadata through CAS; they are not permission to delete physical shared-storage objects. Keep resource, storage and conflict metrics during operations.

## Plan an administrative window

Identify the active owner and driver, reserve sufficient traversal budgets, and schedule checks when concurrent maintenance will not invalidate the desired view. Verify integrity and history using the APIs in the [Core reference](../reference/core-api.md); use bounded history pages for large databases and retain the results and errors. A continuation is progress information, not proof that an independently changing history was completely checked.

Inspect errors before retrying with different limits. A budget exhaustion or cancellation does not by itself establish corruption. Logical terminal-ownership cleanup is separate from physical object reclamation; follow [safe reclamation](garbage-collection.md) before removing anything from storage.
