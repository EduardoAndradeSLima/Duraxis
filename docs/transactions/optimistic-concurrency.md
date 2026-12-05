<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Optimistic concurrency

Optimistic is the default. Core records point and write dependencies and compares them with the current published view before CAS. Compatible unrelated commits can rebase; conflicting records, absence/ABA uncertainty, predicate observations and catalog changes may reject the transaction. Catch TransactionConflictError outside the callback. Retry only a deliberately repeatable complete business operation, with a bounded policy and idempotent external effects. The engine does not silently replay callbacks.

## Detect a conflicting change

The [Workspace example](../examples/workspace.ts) starts two `orm.transaction` callbacks against project `p1`. Each obtains its repository from its own callback manager, reads the same project and waits at a barrier. Both attempt a different `name` update. The assertions require exactly one fulfilled transaction and one rejection whose reason is `TransactionConflictError`.

A service should catch that error outside its transaction callback. If the business operation can safely be repeated, read fresh state and retry the whole operation with a bounded attempt count and backoff. Do not retry a non-idempotent payment, notification or other external effect merely because a database error was thrown. A commit response may instead be uncertain: handle `CommitOutcomeUnknownError` through the [outcome procedure](../operations/unknown-outcomes.md), which is a different case from an observed conflict.

For a known, highly contended capacity identity, compare the [pessimistic reservation example](../examples/reservations.ts). It acquires record ownership and asserts that two concurrent requests cannot consume a single available unit twice. Neither approach automatically protects arbitrary future records matching a predicate.
