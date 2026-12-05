<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Build a self-contained Disk application

Persist a service on an exclusively owned local directory.

## Scenario and requirements

Data must survive a graceful close/reopen while one application owns the directory.

## Architecture and configuration

Use a factory returning AsyncDiskStorageDriver.open and runtime-owned cleanup. Start from the [working disk application](../examples/disk.ts) and [shared configuration](../fundamentals/configuration.md).

## Implementation walkthrough

Run the Disk example, which writes a user, closes the database and driver, reopens the same directory and verifies the record. Configure a project-relative data directory through the driver context.

Enable shutdown handling before accepting traffic, drain requests, close the runtime and then allow a replacement owner to open.

## Operation and verification

Inspect durability capabilities on the target filesystem. For abandoned ownership use documented manual verification; optional dead-process recovery has specific Linux/filesystem checks, not a generic distributed lease.

Use [queries](../queries/introduction.md), [transaction errors](../transactions/error-handling.md) and [deployment controls](../operations/deployment.md) when extending this scenario. These guides describe implementation choices, not existing customer deployments.
