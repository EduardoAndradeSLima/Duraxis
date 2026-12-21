<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Resource management

Bound engine work and make failure cleanup deterministic.

## Decision and implementation

Database/query/transaction scopes reserve working bytes, pending operations, snapshots, iterators, result rows and deadlines. TraversalBudget governs administrative graph walks. OperationOwner keeps in-flight uncertain mutation work protected while publication settles.

## Correctness, failure and cost

Exhaustion and cancellation are distinct errors, never partial successful aggregates. Reservations release after completion, exception, early return and shutdown. Accounted bytes are estimates, not V8 heap limits. Size query cardinality and migration write sets independently.

## Implementation evidence

- [Source](../../packages/core/src/resources/resource-manager.ts)
- [Tests](../../packages/core/src/__test__/query/traversal-cancellation.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
