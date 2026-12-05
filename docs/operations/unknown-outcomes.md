<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Unknown commit outcomes

A timed-out conditional publication may have committed. Preserve CommitOutcomeUnknownError transaction identity, query getCommitStatus or resolveCommitOutcome and retain unknown when evidence is inconclusive. Durable outcome roots survive checkpoints and logical ownership cleanup, but missing/expired transient evidence never proves rollback. Use application idempotency for payments, notifications or other nontransactional effects. Durable outcome evidence is retained without automatic pruning, so plan for its storage growth.

## Reconcile before retrying

Record the transaction ID and the application's business or idempotency key when the error reaches the service boundary. Query `await database.resolveCommitOutcome(transactionId)`: `COMMITTED` means the published write must not be repeated; `NOT_COMMITTED` permits a carefully controlled retry; `UNKNOWN` means retain the pending case and investigate or retry reconciliation. `getCommitStatus` exposes the detailed status using its own documented result values.

For a payment or notification, consult the external provider using the same business key. Do not issue an unguarded second external effect based only on a timeout. Monitor unresolved outcomes and durable evidence growth. See [transaction error handling](../transactions/error-handling.md) and [recovery architecture](../architecture/recovery.md).
