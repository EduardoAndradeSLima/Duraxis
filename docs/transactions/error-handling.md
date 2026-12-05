<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Transaction errors

TransactionConflictError means dependencies could not be validated; a bounded business retry may be appropriate. LockUnavailableError and deadlock-prevention/ownership errors end protected work according to the lock policy. ResourceExhaustedError and OperationCancelledError indicate budget/cancellation failures. CommitOutcomeUnknownError means publication may have succeeded: retain the transaction identity and reconcile through getCommitStatus/resolveCommitOutcome before repeating a non-idempotent operation. TransactionStateError and Nest context errors indicate lifetime misuse. See [unknown outcomes](../operations/unknown-outcomes.md) and the [error reference](../reference/errors.md).

## Choose the recovery path

Catch failures outside the callback. For `TransactionConflictError`, retry the entire operation only if it can be repeated safely, with a bounded attempt count and backoff. For a lock error, return or retry according to the request's contention policy. For cancellation or resource exhaustion, reduce work or adjust an intentional budget before retrying.

For an unknown commit outcome, retain the transaction ID from the error and call `database.resolveCommitOutcome(transactionId)` or inspect `database.getCommitStatus(transactionId)`. A committed result means do not repeat the write; a confirmed not-committed result permits an application-controlled retry; an unknown result requires further reconciliation. Persist an application idempotency key when coordinating external effects. The [operational procedure](../operations/unknown-outcomes.md) explains why a missing response is not proof of rollback.
