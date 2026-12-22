<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Deploy & Operate

Duraxis runs inside your Node.js application and uses a storage driver you configure. Choose the driver and ownership boundary before opening the database; maintenance and recovery depend on both.

## Deploy

- [Choose a driver](../storage/choosing-a-driver.md): compare volatile Memory, local Disk, Amazon S3 and custom drivers.
- [Deploy an application](deployment.md): choose namespace, ownership and shutdown behavior.
- [Configure storage authorization](authorization.md): grant only the operations your deployment needs.
- [Review security practices](security-practices.md): protect credentials, data directories and cursor keys.

## Operate

- [Set resource budgets](resource-budgets.md) before accepting application work.
- [Observe query plans and metrics](observability.md) to distinguish planned behavior from actual reads.
- [Check integrity](integrity.md) and [back up or recover](backup-recovery.md) using the documented driver workflow.
- [Manage maintenance](maintenance.md) and [garbage collection](garbage-collection.md) within ownership and reachability limits.
- [Upgrade packages and formats](upgrades.md) deliberately; configuration changes do not convert stored data.

## Troubleshoot

- [Diagnose by symptom and error](troubleshooting.md).
- [Handle conflicts](conflicts.md) with bounded retries.
- [Reconcile unknown commit outcomes](unknown-outcomes.md) before repeating a non-idempotent action.
- [Protect cursor operations](cursor-security.md) when continuing paged queries.

The [CLI guide](../cli/README.md) covers setup and migrations. APSE automatic-maintenance and custom-composition limitations are documented in [APSE operations](../architecture/apse/operations.md).
