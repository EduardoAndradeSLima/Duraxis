<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Application error reference

| Error or category                                                       | Response                                                              |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------- |
| TransactionConflictError                                                | Bounded, repeatable business retry after re-read                      |
| CommitOutcomeUnknownError                                               | Reconcile transaction identity; retain unknown without evidence       |
| ResourceExhaustedError                                                  | Inspect cardinality/budget; no silent truncation                      |
| OperationCancelledError                                                 | Close owned work and propagate cancellation                           |
| IndexRequiredError                                                      | Design an indexed selector rather than forcing a full mutation scan   |
| ForeignKeyViolationError family                                         | Correct schema/reference or handle a domain constraint                |
| UniqueIndexViolationError                                               | Handle the domain uniqueness conflict                                 |
| TransactionStateError / TransactionContextClosedError                   | Correct lifetime/await/iterator usage                                 |
| LockUnavailableError / DeadlockPreventionError / LockOwnershipLostError | End protected work; follow the contention policy                      |
| StorageError                                                            | Inspect typed code, ownership and uncertainty at the adapter boundary |

Exact constructors, fields and exported names appear in the generated package references. Catch typed errors where the corresponding package exports them; do not match incidental message text as a stable protocol. Never classify an uncertain mutation as rolled back merely because an exception occurred.
