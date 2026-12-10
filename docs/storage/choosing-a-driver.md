<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Choose a storage driver

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

| Driver | Best starting fit                      | Ownership and operations                                        |
| ------ | -------------------------------------- | --------------------------------------------------------------- |
| Memory | isolated tests and ephemeral workloads | process-local, volatile, bounded object storage                 |
| Disk   | self-contained persistent service      | one owner per local directory; journal recovery; graceful close |
| S3     | one runtime per namespace              | exclusive claim, conditional service, IAM and reconciliation    |
| Custom | existing specialized storage           | verified bounded reads, versions and conditional semantics      |

Use driver factories for runtime-owned resources. Treat migration/export/import as an application operation when changing physical formats; switching an import statement does not convert existing bytes. Review [deployment](../operations/deployment.md), [compatibility](../reference/compatibility.md) and measured workloads for the chosen driver.
