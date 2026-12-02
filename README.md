# Duraxis

Duraxis is a modular embedded database engine for Node.js, written in TypeScript. It separates an object storage contract and drivers from a transactional document engine, an optional ORM, migrations, and NestJS integration. Immutable indexes and conditional publication permit cooperating instances to use shared storage without a separate database server.

[Native batched index joins](docs/batched-index-joins.md) support indexed multi-collection queries, typed ORM aliases, nested relationship hydration and root pagination on a shared snapshot.

Duraxis is **early-stage software** (`0.x`): APIs and persisted formats may change, and production readiness depends on your driver, workload, failure model, and operational controls. Evaluate recovery and backups before relying on it for important data. See [production hardening](docs/production-hardening.md) and [distributed concurrency](docs/distributed-concurrency.md).

## Architecture

```mermaid
flowchart TD
  App[Application] --> Nest[NestJS integration]
  App --> ORM[ORM and repositories]
  Nest --> ORM
  ORM --> Core[Core: transactions, queries, indexes]
  Migrations[Migrations and CLI] --> Core
  Core --> Contract[Storage contract]
  Memory[Memory driver] --> Contract
  Disk[Disk driver] --> Contract
  S3[S3 driver] --> Contract
```

| Package                                                        | Responsibility                                            |
| -------------------------------------------------------------- | --------------------------------------------------------- |
| [`@duraxis/storage`](packages/storage/README.md)               | Object storage contract                                   |
| [`@duraxis/storage-memory`](packages/storage-memory/README.md) | Volatile, process-local storage                           |
| [`@duraxis/storage-disk`](packages/storage-disk/README.md)     | Journaled local filesystem storage                        |
| [`@duraxis/storage-s3`](packages/storage-s3/README.md)         | Amazon S3 storage                                         |
| [`@duraxis/core`](packages/core/README.md)                     | Transactions, documents, indexes, queries and maintenance |
| [`@duraxis/orm`](packages/orm/README.md)                       | Entity mapping and repositories                           |
| [`@duraxis/nestjs`](packages/nestjs/README.md)                 | NestJS integration                                        |
| [`@duraxis/migrations`](packages/migrations/README.md)         | Schema and data migrations                                |
| [`@duraxis/cli`](packages/cli/README.md)                       | Project setup and administration                          |

`packages/storage-testkit` is a private shared driver conformance suite.

## Install and quick start

Requires Node.js 24.15.0 or newer. Install Core and a driver:

```bash
npm install @duraxis/core @duraxis/storage-memory
```

```ts
import { DuraxisDatabase } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const database = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
await database.defineCollection({
  name: "users",
  fields: { id: { type: "string", primary: true }, email: { type: "string", required: true } },
  allowAdditionalFields: false,
  indexes: [{ name: "email", unique: true, field: "email" }],
});
await database.transaction(async (tx) => {
  await tx.insertDocument("users", { id: "user-1", email: "user@example.com" });
});
const user = await database.getDocument("users", "user-1");
await database.close();
```

The memory driver is volatile. Use the disk or S3 package when persistence is required, and read its driver-specific operational constraints. ORM and NestJS users also need TypeScript decorator configuration; see the package guides.

## Documentation and contributing

Start with the [documentation index](docs/README.md), [test guide](docs/testing.md), and [benchmark guide](benchmarks/README.md). For local development use Node.js from `.node-version` and pnpm 12.16.1:

```bash
pnpm install --frozen-lockfile
pnpm format:check
pnpm build
pnpm typecheck:only
pnpm test:run
pnpm pack:check:built
```

Releases use independent Changesets; see the [release guide](docs/releasing.md). Licensed under [ISC](LICENSE).
