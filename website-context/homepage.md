<p align="center">
  <img src="../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Your application. Your choice. Your database.

The stable embedded database framework for TypeScript and Node.js. Duraxis runs in the application process and exposes a shared document, query, index and transaction model through Core, ORM or NestJS.

## Hero

Keep database execution in your Node.js application. Choose an integration and a documented physical composition without running a separate Duraxis database server.

```bash
npx --package @duraxis/cli@latest duraxis init
```

[Start building](../docs/getting-started/introduction.md) · [Explore the project](https://github.com/Joaopdiasventura/Duraxis)

## Why Duraxis

“Your application” means the engine shares your application's process and lifecycle. “Your choice” means selecting among documented drivers, physical engines, codecs and optimizer options. “Your database” means those choices use Duraxis's shared document, query, index and transaction model. Not every combination is supported: CPSE remains the default, while fixed/manual APSE built-in compositions are stable and opt-in. Automatic APSE maintenance and custom codecs or drivers remain experimental. Duraxis does not pick the best engine automatically, and selecting a codec does not convert existing data.

[Explore the framework](../docs/product/why-duraxis.md).

## Developer experience

Define entities and relationships, write through typed repositories and compose immutable queries with inferred aliases. The [Duraxis Workspace example](../docs/examples/workspace.ts) demonstrates the complete model and transaction lifecycle.

## Flexible storage

Choose a storage driver, physical engine, codec and optimizer options from the documented composition surface. Memory is volatile and process-local; Disk persists locally with exclusive directory ownership; S3 follows its documented ownership and recovery contract. Each choice has different durability and operational consequences, and every combination is not supported. Fixed/manual APSE built-in compositions are stable and opt-in; benchmark results vary by workload and include regressions. Custom codecs and drivers and APSE automatic maintenance remain experimental.

[Explore composition choices](../docs/product/why-duraxis.md) · [Choose a storage driver](../docs/storage/choosing-a-driver.md).

## Powerful database engine

Use indexes, joins and grouped aggregates in a shared snapshot. Optimistic dependency validation and pessimistic record ownership support different concurrency needs. Eligible covering indexes avoid document retrieval.

[Explore queries](../docs/queries/README.md) · [Understand transactions](../docs/transactions/README.md).

## Performance

In a recorded 10K Memory grouped workload, covering execution eliminated 10,000 document GETs and reduced logical GETs from 10,664 to 486. Results are workload-specific; logical GETs do not represent AWS bills.

[Read the measurement and methodology](../docs/performance/aggregations.md).

## Under the hood

Immutable B+Trees retain snapshot roots. Conditional publication connects prepared changes through one authoritative head. Query planning, leases and fencing make execution and coordination inspectable.

[Explore the architecture](../docs/architecture/README.md).

## Use cases and ecosystem

Build document collaboration, reservation and inventory services with Core, ORM, NestJS, migrations, CLI and storage drivers. The guides describe implementation scenarios, not customer deployments.

[Find a guide](../docs/guides/README.md) · [Explore packages](../docs/product/ecosystem.md).

## Start building

Choose the Core, standalone ORM or NestJS path and run a complete application. Duraxis is open source under ISC.

[Start building](../docs/getting-started/introduction.md) · [Documentation](../docs/README.md) · [GitHub](https://github.com/Joaopdiasventura/Duraxis).
