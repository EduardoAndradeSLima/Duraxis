<p align="center">
  <img src="../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Your application. Your storage. Your database.

The stable embedded database framework for TypeScript and Node.js. Duraxis V1 is generally available. Duraxis brings a transactional engine, typed ORM, native queries, migrations and pluggable storage into your Node.js application.

## Hero

Build data-driven applications with greater control over persistence architecture, without managing a dedicated Duraxis database server.

```bash
npx --package @duraxis/cli@latest duraxis init
```

[Start building](../docs/getting-started/introduction.md) · [Explore the project](https://github.com/Joaopdiasventura/Duraxis)

## Why Duraxis

Choose where data lives, build with TypeScript, coordinate related changes and process data inside one native engine. Shared configuration, migrations and CLI tooling connect development and deployment.

[Explore the framework](../docs/product/why-duraxis.md).

## Developer experience

Define entities and relationships, write through typed repositories and compose immutable queries with inferred aliases. The [Duraxis Workspace example](../docs/examples/workspace.ts) demonstrates the complete model and transaction lifecycle.

## Flexible storage

**One engine. Multiple storage possibilities.** Use Memory for isolated tests, Disk for an exclusively owned local directory, stable Amazon S3 with shared ownership by default and explicit exclusive ownership when needed, or a verified custom driver. S3 shared ownership supports hot reload and abrupt termination; concurrent shared writers remain experimental. Each choice has its own durability, ownership and recovery conditions.

[Choose storage](../docs/storage/choosing-a-driver.md).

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
