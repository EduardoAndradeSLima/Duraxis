<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Start

Use this section to get a first database running. Core is the smallest dependency surface; the standalone ORM adds entity mapping, and NestJS adds dependency injection and transaction propagation.

## Prerequisites

Use Node.js 24.15.0 or newer, npm or pnpm, and a TypeScript project configured for ESM/NodeNext. The [installation guide](installation.md) gives the compiler settings and package commands. Save examples as `src/main.ts`; compile with `npx tsc` and run `node dist/main.js`.

## Choose a path

- [Core](quick-start.md): collections, transactions and native queries without an ORM.
- [Standalone ORM](standalone.md): entities and repositories in a plain Node application.
- [NestJS](nestjs.md): injected repositories in a Nest application context; use the [HTTP application guide](../guides/nestjs-application.md) for a real request.

Each complete example states its package requirements, file/run steps, expected output and cleanup. Memory is volatile. For data that must survive process exit, use the [Disk close/reopen guide](../guides/disk-applications.md).
