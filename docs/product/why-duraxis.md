<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Why Duraxis

Duraxis is an embedded database framework for TypeScript and Node.js. The database engine runs in the application process: application code opens a database, performs transactions and queries, and closes the resources it owns. There is no separate Duraxis database server to deploy. That puts persistence in the application lifecycle and makes the application responsible for choosing and operating its storage driver.

Choose Duraxis when you want transactional document persistence and native queries in the same TypeScript application that owns the business workflow. Core exposes database and transaction operations directly; the ORM adds typed entities and repositories; NestJS integrates those repositories and transactions with dependency injection. These entry points use the same document, query, index and transaction model.

## What the slogan means

- **Your application.** Duraxis is embedded in the Node.js process. Use [Core](../getting-started/quick-start.md), [standalone ORM](../getting-started/standalone.md), or [NestJS](../getting-started/nestjs.md), according to how your application is structured.
- **Your choice.** Select a documented [storage driver](../storage/choosing-a-driver.md), [physical engine and codec](../architecture/apse/README.md), and [query optimizer options](../queries/optimization.md). CPSE is the default engine. APSE is an opt-in physical engine; its fixed/manual built-in compositions are stable. Automatic APSE maintenance and custom codecs or drivers remain experimental.
- **Your database.** These choices sit below one logical model for documents, indexes, queries, joins, aggregates and transactions. Changing physical composition does not change the logical API, but only documented combinations are supported. Duraxis does not choose the best engine for a workload, and changing a codec does not convert existing data.

## Choices and trade-offs

Memory is volatile and process-local, so it suits tests and ephemeral workloads. Disk persists locally and requires exclusive ownership of its directory. S3 uses conditional object operations with documented ownership and recovery limits; it does not make every multi-instance pattern supported. A custom driver must satisfy Duraxis's storage contract and remains experimental unless separately qualified. See the [driver comparison](../storage/choosing-a-driver.md) and [storage operations](../operations/README.md) before deployment.

CPSE is the default physical engine. APSE allows explicit record and index policies and supports the built-in JSON, Segmented and Binary codecs in stable fixed/manual compositions with official drivers. Those combinations are functional support commitments, not claims that APSE is faster. Measurements show workload-dependent trade-offs, including regressions and increased retained storage in some workloads; review the [APSE qualification and benchmark evidence](../architecture/apse/qualification.md) before selecting it. The [physical compatibility matrix](../reference/compatibility.md#supported-physical-composition-maturity) lists composition status.

Because the engine is embedded, compute and process failure are coupled to the application. A separate database service may be a better fit when you need independent scaling and operations, replication or high availability, unrestricted distributed writers, or features outside the [documented capabilities](features.md). Duraxis also leaves backup, capacity, access control and infrastructure configuration to the deployment owner.

## Start with a real configuration

Choose an API entry point in the [getting-started guide](../getting-started/introduction.md), then begin with CPSE and Memory for an executable local example. Move to Disk or S3 only after reviewing that driver's ownership and recovery contract. The complete [Core](../examples/core.ts), [ORM](../examples/standalone.ts), [NestJS](../examples/nestjs.ts), and [APSE](../examples/apse.ts) examples show initialization and cleanup; they are validated from their canonical TypeScript files.

For implementation details, use the [architecture overview](../architecture/overview.md), [compatibility contract](../reference/compatibility.md), [storage driver guide](../storage/choosing-a-driver.md), and [query optimization guide](../queries/optimization.md). These references remain authoritative for limits and supported options.
