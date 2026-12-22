<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Architecture overview

Duraxis separates the application API from the logical database model and from the physical representation and storage. This lets an application choose an integration and a documented physical composition while keeping document, query, index and transaction semantics in Core.

## Four boundaries

1. **Application integration:** TypeScript code enters through Core, ORM, or NestJS. ORM maps entities and repositories; NestJS wires application providers. These integrations run in the same Node.js process as the database.
2. **Logical engine:** Core owns collections, documents, indexes, transactions and query execution. Joins and aggregates operate on the shared logical model and transaction context.
3. **Physical engine and codec:** CPSE is the default physical engine. APSE is opt-in and exposes record and index policies. A codec controls persisted representation. Engine and codec are independent choices, and supported combinations validate persisted identity when opening a namespace. Selecting another codec does not convert existing data.
4. **Storage driver:** Memory, Disk and S3 implement the storage contract beneath the physical engine. Each has distinct persistence, ownership, concurrency and recovery conditions; those constraints continue to apply to every engine and codec.

```mermaid
flowchart TD
  App[TypeScript application] --> Integration[Core, ORM or NestJS]
  Integration --> Logical[Core logical engine and transactions]
  Logical --> Physical[CPSE default or opt-in APSE]
  Physical --> Codec[Built-in or custom codec]
  Codec --> Driver[Memory, Disk, S3 or custom driver]
```

The diagram describes components within the application process, not a separate Duraxis server. The exact available and stable combinations are listed in the [compatibility matrix](../reference/compatibility.md); inspect runtime selection with `DuraxisDatabase.explainConfiguration()`.

## Operational boundaries

The embedded model couples database execution to application process capacity and lifecycle. Driver contracts define ownership, concurrency, resource bounds and recovery. S3's conditional object behavior and recovery procedures are documented in [S3 storage](../storage/amazon-s3.md) and [offline recovery](../operations/s3-offline-recovery.md). Distributed coordination details do not imply that unrestricted shared writers, failover or destructive garbage collection are supported.

Continue with [package boundaries](package-boundaries.md), the [storage contract](storage-contract.md), [physical formats](physical-formats.md), or [APSE composition and operations](apse/README.md). The architecture index links to detailed implementation contracts and tests.
