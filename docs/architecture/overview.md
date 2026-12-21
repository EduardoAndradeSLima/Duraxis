<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Architecture overview

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Keep application APIs, engine decisions and physical storage in separate layers.

## Decision and implementation

Applications enter through Core, ORM or NestJS. ORM maps metadata and Nest resolves context; both use the same Core transactions and native query infrastructure. The driver performs conditional object operations. CLI and migrations support the lifecycle without joining the application hot path.

## Correctness, failure and cost

Layer-specific ownership prevents an ORM query from bypassing snapshot or resource rules. Failure propagates through the owning operation and cleanup scopes. The framework trades server process administration for explicit storage and application lifecycle control.

## Implementation evidence

- [Source](../../packages/core/src/database/duraxis-database.ts)
- [Tests](../../packages/core/src/__test__/transactions/duraxis-database.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)

## Execution boundaries

```mermaid
flowchart TD
  App[TypeScript application] --> Core[Core transactions and native queries]
  App --> ORM[Typed ORM]
  App --> Nest[NestJS services]
  Nest --> ORM
  ORM --> Core
  CLI[CLI configuration and tooling] --> Migrations[Migration runner]
  Migrations --> Core
  Core --> Contract[Conditional object storage contract]
  Contract --> Driver[Selected Memory Disk or S3 driver]
```

The diagram represents execution and lifecycle dependencies, not separate database services. Each application installs the layers it uses and provisions the operating model required by its chosen driver.
