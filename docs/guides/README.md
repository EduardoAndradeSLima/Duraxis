<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Build application workflows

Start with a working [Core](../getting-started/quick-start.md), [standalone ORM](../getting-started/standalone.md) or [NestJS](../getting-started/nestjs.md) setup. These end-to-end recipes use Memory for local examples and Disk where persistence matters.

## Application features

- [Build a REST API](rest-api.md): validate an HTTP boundary and call transaction-aware services.
- [Build a document platform](document-platform.md): model related documents and aggregate comments.
- [Build an inventory service](inventory.md): validate stock changes and perform bounded batches.
- [Reserve limited inventory](reservations.md): protect read-modify-write invariants under concurrency.
- [Use native queries for analytics](native-analytics.md): filter, group and aggregate without loading every document.
- [Manage schema evolution](schema-migrations.md): add fields and indexes while retaining existing data.

## Choose an operating recipe

- [Test with Memory](memory-testing.md): isolate tests and close the runtime after each case.
- [Persist on Disk](disk-applications.md): close and reopen the same directory.
- [Configure S3](s3-deployment.md): use the AWS credential chain and namespace ownership rules.
- [Handle concurrent writes](concurrent-writes.md): compare optimistic conflicts with pessimistic ownership.
- [Build a NestJS HTTP application](nestjs-application.md): issue a request against an ephemeral local server.

Recipes explain their setup, expected result and relevant boundaries. For individual API signatures, use [Core](../reference/core-api.md), [ORM](../reference/orm-api.md) and [NestJS](../reference/nestjs-api.md) references.
