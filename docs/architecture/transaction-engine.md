<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Transaction engine

Validate a business change before publishing a new shared state.

## Decision and implementation

Transactions capture a view, record dependencies and stage writes. CommitCoordinator prepares immutable data/index objects and a commit record, then conditionally advances the authoritative head. Compatible contention retries preparation without replaying callbacks.

## Correctness, failure and cost

Published roots agree with documents and final schema. Conflicting dependencies reject; unknown publication responses require outcome evidence. Application external side effects are not rolled back. Write staging and commit preparation have bounded admission.

## Implementation evidence

- [Source](../../packages/core/src/commit/commit-coordinator.ts)
- [Tests](../../packages/core/src/__test__/transactions/record-rebase.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)

## Lifecycle from snapshot to outcome

1. **Start and observe.** An optimistic transaction captures the published manifest and storage version. Point reads and predicates record dependencies; staged writes are visible to later operations in the same transaction. A pessimistic transaction acquires ownership for an initial identity before capturing its protected view.
2. **Stage and validate.** Mutations prepare document, index and catalog changes. Validation checks field rules, uniqueness, foreign keys, read/write dependencies and conflicting ownership. Resource scopes admit the working set and bound pending work.
3. **Prepare immutable state.** The coordinator writes new document objects, copy-on-write index nodes and a commit record. Existing snapshots continue to refer to their old roots.
4. **Conditionally publish.** One conditional Control Head mutation publishes the new data roots and preserves current control roots. A known rejected comparison permits bounded revalidation/repreparation if dependencies remain compatible; the application callback is not replayed.
5. **Determine the outcome.** Successful publication establishes the visible state. An uncertain response is reconciled against durable outcome evidence; lack of evidence remains unknown. Application side effects outside the database cannot be rolled back by this protocol.
6. **Release.** The transaction closes query contexts, iterators, reservations and ownership according to its outcome. Terminal ownership revocation and committed evidence participate in the control protocol.

Record locks protect identities rather than arbitrary predicate ranges. Predicate observations and catalog dependencies can conservatively conflict with concurrent changes. Memory and I/O are bounded by configured admission, but retained transaction writes and process RSS are distinct quantities. See [distributed coordination](../transactions/distributed-specification.md) and [unknown outcomes](../operations/unknown-outcomes.md) for lease recovery and operational response.
