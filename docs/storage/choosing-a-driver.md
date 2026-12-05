<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Choose a storage driver

| Driver | Best starting fit                      | Ownership and operations                                            |
| ------ | -------------------------------------- | ------------------------------------------------------------------- |
| Memory | isolated tests and ephemeral workloads | process-local, volatile, bounded object storage                     |
| Disk   | self-contained persistent service      | one owner per local directory; journal recovery; graceful close     |
| S3     | cooperating application instances      | conditional object service, shared protocol, IAM and reconciliation |
| Custom | existing specialized storage           | verified bounded reads, versions and conditional semantics          |

Use driver factories for runtime-owned resources. Treat migration/export/import as an application operation when changing physical formats; switching an import statement does not convert existing bytes. Review [deployment](../operations/deployment.md), [compatibility](../reference/compatibility.md) and measured workloads for the chosen driver.
