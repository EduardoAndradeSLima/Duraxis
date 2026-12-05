<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Safe reclamation

Local exclusive maintenance can use GarbageCollector and reachability traversal under its documented controls. Shared S3 destructive reclamation remains unsupported until remote snapshot and preparation reachability protection is established. Inventory entries are unverified physical facts. Preserve control/outcome roots during checkpoints and retain data needed by captured snapshots. cleanupOwnership removes logical terminal locks/leases and differs from physical object deletion. See [GC architecture](../architecture/garbage-collection.md).

## Decide whether reclamation is safe

For an exclusively owned local database, establish the maintenance window and retained snapshots before using the supported collector and reachability controls. Run inventory and verification first, preserve the current roots and outcome evidence, and review failures before resuming application traffic. A list of unreferenced-looking objects is not sufficient evidence while snapshots or in-progress preparation can still reference them.

Do not perform destructive shared S3 reclamation with the current implementation. A lifecycle rule that removes objects by age can violate the same reachability requirement; exclude the database namespace unless the retention policy is independently proven safe. Logical `cleanupOwnership` removes eligible terminal lock/lease metadata, not physical database objects.
