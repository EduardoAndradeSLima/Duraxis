<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Build a reservation service

Enforce capacity with a protected record update.

## Scenario and requirements

Concurrent requests must not allocate more units than a known resource owns.

## Architecture and configuration

Use an inventory-like capacity document and a pessimistic write transaction. One identity represents the capacity being guarded. Start from the [working core application](../examples/core.ts) and [shared configuration](../fundamentals/configuration.md).

## Implementation walkthrough

The [reservation example](../examples/reservations.ts) creates a `capacity` collection with a required nonnegative integer `available`, inserts one unit under `room`, then reads and decrements it inside a `PESSIMISTIC_WRITE` callback. The complete transaction is shown in [pessimistic writes](../transactions/pessimistic-concurrency.md). For a full service, record the reservation in another collection within that same callback after defining its schema.

Use a primary identity to lock absence when creating a capacity record. Treat LockUnavailableError as a contention result and apply a bounded request policy.

## Operation and verification

WAIT/Wait-Die policies prevent indefinite lock cycles, not arbitrary predicate phantoms. Add an application idempotency key for retryable requests and reconcile uncertain publication before charging a customer.

Use [queries](../queries/introduction.md), [transaction errors](../transactions/error-handling.md) and [deployment controls](../operations/deployment.md) when extending this scenario. These guides describe implementation choices, not existing customer deployments.

## Runnable concurrency check

The [reservation application](../examples/reservations.ts) initializes one available unit and starts two concurrent pessimistic transactions. Each reads and updates the same protected identity. Its assertion requires exactly one successful reservation and a final capacity of zero; a conflicting request can fail or observe no remaining capacity. Compile it with the [TypeScript setup](../getting-started/installation.md) and run the emitted file. Expected output: `Concurrent reservation example passed`.

The example demonstrates capacity protection for one known identity. It does not reserve a range of future records. For a real request, persist the reservation record in the same transaction, use a business idempotency key, and reconcile an unknown commit outcome before repeating external effects.
