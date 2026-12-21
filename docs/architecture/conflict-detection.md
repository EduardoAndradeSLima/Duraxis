<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Record-level conflict detection

Allow compatible independent commits without guessing about observations.

## Decision and implementation

Read/write sets and recorded identities are compared during rebase; catalog signatures and predicates add dependencies. Missing observations conservatively detect changed-generation ambiguity, including delete/reinsert ABA cases.

## Correctness, failure and cost

A compatible unrelated update can commit; stale record or catalog dependencies fail. Predicate tracking can intentionally conflict more broadly than row-level point tracking. Tests use concurrent instances and publication races; applications should implement bounded, explicit retry policies.

## Implementation evidence

- [Source](../../packages/core/src/transactions/transaction.ts)
- [Tests](../../packages/core/src/__test__/transactions/record-rebase.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
