<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Operations

Choose a topic to move from application decisions to the corresponding implementation and operating contract.

- [Deploy a Duraxis application](deployment.md): Choose a driver-specific ownership model before serving requests.
- [Connection lifecycle](lifecycle.md): Close the owner that created the connection.
- [Resource budgets](resource-budgets.md): Set admission and working-state ceilings explicitly.
- [Application and storage security](security-practices.md): Align access controls with the real trust boundary.
- [Storage authorization](authorization.md): Provision permissions separately from collection names.
- [Data integrity](integrity.md): Verify reachable state using bounded checks.
- [Cursor operations](cursor-security.md): Keep continuation confidential and bound to the intended query.
- [Backup and recovery](backup-recovery.md): Restore a consistent storage view and verify it before serving traffic.
- [Conflict handling](conflicts.md): Make bounded business retries explicit.
- [Unknown commit outcomes](unknown-outcomes.md): Reconcile durable evidence before repeating a business action.
- [Maintenance](maintenance.md): Use ownership and traversal controls for administrative work.
- [Observability](observability.md): Distinguish planned strategies from actual storage work.
- [Safe reclamation](garbage-collection.md): Delete only what the supported reachability model proves disposable.
- [Troubleshooting](troubleshooting.md): Diagnose the failing boundary before applying a remedy.
- [Upgrade procedures](upgrades.md): Review independently versioned APIs and physical formats together.
