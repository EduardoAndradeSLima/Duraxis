<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Storage contract

Give the engine a reliable conditional object primitive.

## Decision and implementation

StorageDriver returns isolated byte arrays with opaque versions. Conditional put/delete results distinguish known conflict from unknown mutation outcome. Core requires verified bounded reads; optional iteration, ownership and metrics extend the interface.

## Correctness, failure and cost

A version must identify the actual current object across replacement and recreation. Every cooperating writer obeys the conditions. False capability claims or external unconditional writes invalidate the model. Listing order and cancellation are tested by conformance suites.

## Implementation evidence

- [Source](../../packages/storage/src/contracts/storage-driver.interface.ts)
- [Tests](../../packages/storage-testkit/src/storage-conformance.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)

## Storage and publication boundary

Core builds a database out of versioned object reads and conditional mutations rather than relying on a driver's internal layout. Immutable document, index and commit objects become visible when the authoritative control head is conditionally advanced. A snapshot retains references to the roots it observed; the physical objects must remain available while those references are in use.

Memory is process-local, Disk maintains a journal and exclusive ownership, and S3 uses conditional object operations. Their operational and durability boundaries differ even though they implement the shared contract. Known precondition failure can be handled differently from an uncertain mutation response, where publication must be reconciled. Object-size limits, cancellation and checksums protect execution but do not authenticate an untrusted writer. See [physical formats](physical-formats.md), [transaction lifecycle](transaction-engine.md) and each [storage driver](../storage/README.md).
