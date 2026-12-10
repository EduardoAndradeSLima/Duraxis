<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Backup and recovery

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

For Disk, close the owning application, preserve the complete directory/journal/object state and restore under exclusive ownership on a compatible filesystem/format. Test reopen and integrity checks on the restored copy. For S3, coordinate writers and capture a consistent namespace view according to your storage backup process; arbitrary per-object rollback/version copying can violate ETag/ABA and control-head assumptions. There is no universal online backup/restore API. Separate a known coherent snapshot backup from an inventory of objects, and rehearse transaction outcome reconciliation.

## Rehearse a Disk restore

1. Stop request handling and await shutdown of the application that owns the directory. Confirm no CLI process or other owner has it open.
2. Copy the complete database directory, including journal and object state, to the backup location. Protect it using the same access controls as production data.
3. Restore a copy into an isolated directory on a compatible filesystem. Open it exclusively with the Disk driver, run the supported integrity and history checks, and verify representative application records.
4. Close the test database and document the restore point and verification result. If reopening or validation fails, preserve the copy for investigation; do not delete guards or overwrite the original to force progress.

For S3, first establish a coherent namespace backup procedure with all cooperating writers; independent object copies or arbitrary version restoration are not a proven consistent database snapshot. Test the procedure in an isolated namespace before relying on it. See [Disk ownership](../storage/disk.md) and [integrity checks](integrity.md).
