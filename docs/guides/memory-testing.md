<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Test with Memory Storage

Create isolated service tests with the same native execution engine.

## Scenario and requirements

Tests should control catalog, records, clock and lifetime without sharing persistent state.

## Architecture and configuration

Create a fresh MemoryStorageDriver and runtime per fixture. Start from the [working core application](../examples/core.ts) and [shared configuration](../fundamentals/configuration.md).

## Implementation walkthrough

Run the executable Core, ORM and Nest examples as fixtures. Seed through transactions, assert grouped results, throw from a callback to verify rollback and always close in finally. DuraxisDatabaseOptions.clock can supply a controlled clock for generated timestamps.

Use the existing aggregate integration tests as examples of pending-write and SQLite/reference comparisons.

## Operation and verification

Memory semantics do not establish filesystem synchronization or AWS behavior. Add driver-specific persistence/process tests before deploying on Disk/S3.

Use [queries](../queries/introduction.md), [transaction errors](../transactions/error-handling.md) and [deployment controls](../operations/deployment.md) when extending this scenario. These guides describe implementation choices, not existing customer deployments.
