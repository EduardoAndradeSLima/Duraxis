<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Deploy a Duraxis application

Initialize a runtime-owned driver through shared configuration. For Disk, provision one trusted local directory per owner and drain before replacement. For S3, provision the bucket/prefix, IAM and compatible conditional semantics. Apply migrations once under coordinated deployment before starting runtime validate mode. Set resource and request deadlines from measured workload requirements. Use the driver-specific backup/restore procedure and rehearse reopening before rollout.

## Before starting a service

1. Select a driver using [storage selection](../storage/choosing-a-driver.md). Give Disk a trusted local directory owned by one process; give S3 a dedicated prefix, compatible conditional operations and scoped IAM permissions.
2. Supply shared configuration and secrets through the deployment environment. Persist cursor key material across instances or restarts when cursors must remain usable. Factory-created driver ownership makes shutdown responsibility explicit.
3. Back up the existing database and verify that the backup can be restored. Coordinate incompatible writers; a separate CLI process must not open an already-owned Disk directory.
4. Run `migrate:check`, inspect generated artifacts, and apply reviewed migrations before starting application replicas with schema validation. Check `migrate:status` and drift after deployment. Each migration commits independently; external effects are not rolled back.
5. Set query, transaction, result and storage budgets for the expected cardinality. Enable signals and graceful shutdown, drain requests, then await runtime closure. Test behavior under conflicts, resource exhaustion and uncertain commit responses.

Verify startup with a known point read and a representative query. Use EXPLAIN for planned access and query metrics for actual reads; do not interpret logical GETs as AWS billable requests. Alert on conflicts, ownership loss, unknown outcomes and resource exhaustion. A timed-out mutation is not proof of rollback: preserve its transaction identity and follow [outcome reconciliation](unknown-outcomes.md). If recovery cannot establish exclusive Disk access or safe shared-object reachability, stop maintenance and investigate rather than forcing ownership or deleting objects.
