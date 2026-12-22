<p align="center">
  <img src="../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Duraxis documentation

Duraxis is an embedded TypeScript database framework. Pick a task to get a working example, expected result, operational limits and links to the relevant API reference.

## Understand Duraxis

- [What Duraxis is and why to choose it](product/why-duraxis.md): embedded execution, composition choices, trade-offs and limits.
- [Architecture overview](architecture/overview.md): application, logical engine, physical engine/codec and driver boundaries.

## Choose an integration and configure persistence

- [Choose an entry point](getting-started/introduction.md): Core, standalone ORM or NestJS, with links to configuration guidance.
- [Install and configure TypeScript](getting-started/installation.md).
- [Run the Core quick start](getting-started/quick-start.md).
- [Run the standalone ORM quick start](getting-started/standalone.md).
- [Run the NestJS quick start](getting-started/nestjs.md).
- [Choose a storage driver](storage/choosing-a-driver.md), then review [engine and codec composition](architecture/apse/README.md) and [compatibility](reference/compatibility.md).

## Build

- [Model collections and validate documents](fundamentals/collections.md).
- [Map entities and use repositories](orm/repositories.md).
- [Query, project, paginate and stream results](queries/README.md).
- [Use transactions and handle conflicts](transactions/README.md).
- [Build application workflows](guides/README.md).

## Deploy & Operate

- [Choose Memory, Disk, S3 or a custom driver](storage/choosing-a-driver.md).
- [Configure CLI and schema migrations](cli/README.md).
- [Deploy and operate safely](operations/README.md).

## Reference

- [Public package APIs](reference/README.md).
- [Compatibility and maturity](reference/compatibility.md).
- [Errors](reference/errors.md).

## Architecture and contribution

These resources are secondary to the task guides: [architecture](architecture/README.md), [performance evidence](performance/README.md), and [contribution workflow](contributing/README.md).
