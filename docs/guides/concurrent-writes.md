<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Manage concurrent writes

Choose conflict detection or record ownership for business invariants.

## Scenario and requirements

Independent changes should proceed while shared-record invariants remain protected.

## Architecture and configuration

Start optimistic for simple independent writes; use PESSIMISTIC_WRITE for read-modify-write contention on known identities. Start from the [working core application](../examples/core.ts) and [shared configuration](../fundamentals/configuration.md).

## Implementation walkthrough

Use the executable Core transaction functions, then test competing operations with independent database instances against the same compatible driver. Catch TransactionConflictError outside callbacks and bound application retries.

Use the distributed concurrency tests as fault-injection evidence for ownership and lost acknowledgements.

## Operation and verification

All participants must use the same protocol. Snapshot predicates can conservatively conflict, locks cover identities rather than ranges, and external effects are never automatically replay-safe.

Use [queries](../queries/introduction.md), [transaction errors](../transactions/error-handling.md) and [deployment controls](../operations/deployment.md) when extending this scenario. These guides describe implementation choices, not existing customer deployments.
