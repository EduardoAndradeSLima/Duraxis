<p align="center">
  <img src="assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

### The stable embedded database framework for TypeScript and Node.js.

Duraxis brings a transactional database engine, type-safe ORM, native query execution, schema migrations and pluggable storage directly into Node.js applications. Build data-driven services with greater control over persistence architecture, without managing a dedicated database server for the Duraxis engine.

Duraxis 1.0.0 is stable and generally available. All nine public packages follow Semantic Versioning, with stable V1 persistence formats. The [stability contract](docs/reference/stability.md) defines supported public scope. Memory, Disk and Amazon S3 are stable backends. S3 defaults to shared ownership for ordinary hot reload and reopening after abrupt termination; concurrent shared writers remain experimental. Explicit `ownership: "exclusive"` provides one owning runtime per namespace. Destructive S3 GC is unsupported.

## Why Duraxis

- **Optimize query retrieval.** Optional cost-based planning and adaptive materialization complement default Rule-Based planning. See [query optimization](docs/queries/optimization.md).
- **Keep business changes coherent.** Consistent snapshots, dependency validation and conditional publication connect documents, indexes and schema changes.
- **Choose your storage.** Run isolated Memory tests, persist self-contained applications on Disk, or persist an embedded runtime on Amazon S3 with enforced namespace ownership.
- **Compute in the engine.** Native indexed joins, aggregates and eligible index-only plans share the transaction context.
- **Work in TypeScript.** Decorator-based entities, typed repositories and immutable query builders retain field and output-alias inference.
- **Own the lifecycle.** Shared configuration, CLI initialization, migrations, EXPLAIN and resource budgets connect development to operation.

## Install and start

Node.js 24.15.0+ is required. Choose the [Core](docs/getting-started/quick-start.md), [standalone ORM](docs/getting-started/standalone.md) or [NestJS](docs/getting-started/nestjs.md) adoption path.

```bash
npx --package @duraxis/cli@latest duraxis init
```

The official scoped CLI creates one source-root configuration and offers driver, ORM and migration choices. Inspect an existing project with `--dry-run --no-install`; reviewed migration setup uses runtime schema validation.

## Core database

```bash
npm install @duraxis/core @duraxis/storage-memory
```

```ts
import { createDatabase, defineDuraxisConfig } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const database = await createDatabase(
  defineDuraxisConfig({
    driver: () => new MemoryStorageDriver(),
  }),
);
try {
  await database.defineCollection({
    name: "users",
    fields: { id: { type: "string", primary: true }, email: { type: "string", required: true } },
    indexes: [{ name: "email", unique: true, field: "email" }],
  });
  await database.transaction(async (tx) => {
    await tx.insertDocument("users", { id: "user-1", email: "user@example.com" });
  });
  console.log(await database.getDocument("users", "user-1"));
} finally {
  await database.close();
}
```

The factory-created Memory driver is owned by the runtime and is volatile. [The complete Core example](docs/examples/core.ts) also demonstrates a protected update and native count.

## Type-safe ORM and native Query Builder

Add `@duraxis/orm`, enable TypeScript legacy decorators and define entities:

```ts
import { Column, Entity, Index, PrimaryColumn, createORM } from "@duraxis/orm";
import { defineDuraxisConfig } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

@Index("document_node", [
  { property: "documentId", order: "ASC" },
  { property: "nodeId", order: "ASC" },
])
@Entity("comments")
class Comment {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) documentId!: string;
  @Column({ type: "string", required: true }) nodeId!: string;
  @Column({ type: "string", required: true }) body!: string;
}
const orm = await createORM(
  defineDuraxisConfig({
    driver: () => new MemoryStorageDriver(),
    entities: [Comment],
    schema: { mode: "create" },
  }),
);
try {
  await orm.transaction(async (manager) => {
    const comments = manager.getRepository(Comment);
    await comments.insert({
      id: "comment-1",
      documentId: "document-1",
      nodeId: "node-1",
      body: "Review",
    });
    const counts = await comments
      .createQueryBuilder("comment")
      .select({ nodeId: "comment.nodeId" })
      .count("*", "count")
      .where("comment.documentId", "eq", "document-1")
      .groupBy(["comment.nodeId"])
      .getRawMany();
    // Inferred nodeId: string | null; count: number. Includes the pending insert.
    console.log(counts);
  });
} finally {
  await orm.close();
}
```

Object projections, COUNT DISTINCT, SUM, AVG, MIN/MAX, HAVING, DISTINCT and raw streaming execute in Core before entity hydration. Define covering indexes to enable eligible index-only plans. [Query documentation](docs/queries/README.md) explains row multiplication, nulls, ordering and budgets.

## Transactions

Core and ORM callbacks publish related database changes atomically. Optimistic dependency checks are the default; pessimistic write transactions add automatic record ownership for guarded read-modify-write work. NestJS provides declarative propagation through `@Transactional()`.

Use callback repositories and consume streams while the transaction is active. Handle conflicts with deliberate bounded retries and reconcile unknown commit outcomes before repeating non-idempotent actions. See [transactions](docs/transactions/README.md) and the [reservation guide](docs/guides/reservations.md).

## Pluggable storage

| Driver                                   | Application fit                                   | Operating model                                          |
| ---------------------------------------- | ------------------------------------------------- | -------------------------------------------------------- |
| [Memory](docs/storage/memory.md)         | isolated tests and ephemeral work                 | process-local, volatile                                  |
| [Disk](docs/storage/disk.md)             | self-contained persistent services                | exclusive local directory ownership and journal recovery |
| [Amazon S3](docs/storage/amazon-s3.md)   | shared ownership by default; exclusive on request | conditional publication, IAM and outcome reconciliation  |
| [Custom](docs/storage/custom-drivers.md) | specialized object storage                        | verified version/condition and bounded-read contract     |

The execution model stays consistent; physical formats, durability and recovery remain driver-specific.

## NestJS integration

Register `DuraxisModule.forRoot(config)` and `forFeature([Entity])`, inject typed repositories and put service boundaries under `@Transactional()`. Named connections and raw iterators retain active transaction binding. Enable shutdown hooks so owned connections drain and close. The [executable NestJS application](docs/getting-started/nestjs.md) includes configuration, service, module and lifecycle.

## Framework ecosystem

| Package                                                      | Role                                                 |
| ------------------------------------------------------------ | ---------------------------------------------------- |
| [@duraxis/core](packages/core/README.md)                     | Transactional engine, native queries and maintenance |
| [@duraxis/orm](packages/orm/README.md)                       | Typed entities, repositories and relationships       |
| [@duraxis/nestjs](packages/nestjs/README.md)                 | Connections, injection and transaction contexts      |
| [@duraxis/migrations](packages/migrations/README.md)         | Versioned schema/data evolution and history          |
| [@duraxis/cli](packages/cli/README.md)                       | Initialization, configuration and administration     |
| [@duraxis/storage](packages/storage/README.md)               | Conditional object storage contract                  |
| [@duraxis/storage-memory](packages/storage-memory/README.md) | Volatile in-process fixtures                         |
| [@duraxis/storage-disk](packages/storage-disk/README.md)     | Journaled local persistence                          |
| [@duraxis/storage-s3](packages/storage-s3/README.md)         | Conditional Amazon S3 persistence                    |

## Build application workflows

Use the guides for a [REST API](docs/guides/rest-api.md), [document platform](docs/guides/document-platform.md), [reservation service](docs/guides/reservations.md), [inventory service](docs/guides/inventory.md) and [native analytics](docs/guides/native-analytics.md). These are implementation scenarios, not customer deployment claims.

## Measured engineering evidence

In the recorded **10K Memory grouped COUNT/SUM workload**, covering native streaming eliminated **10,000 document GETs** and reduced logical GETs from **10,664 to 486 (95.44%)**. Recorded p50 was **407.57 ms**, versus **509.77 ms** for application grouping, across three repetitions on a shared Linux host. These are workload-specific measurements; logical reads are not AWS bills and SDK-fixture results are not real AWS latency.

Read the [performance methodology and evidence](docs/performance/README.md), including regressions, driver distinctions and memory limits.

## Documentation

Start at the [documentation portal](docs/README.md). Explore [why Duraxis](docs/product/why-duraxis.md), [architecture](docs/architecture/README.md), [operations](docs/operations/README.md), [public APIs](docs/reference/README.md) and [compatibility](docs/reference/compatibility.md). The [website content contract](website-context/README.md) supplies verified information for a separate website implementation.

## Contributing, license and versions

Duraxis is open source under [ISC](LICENSE). Packages version independently. The [compatibility record](docs/reference/compatibility.md) centralizes current maturity, runtime, peer and format guidance; consult each package changelog for release history.

Use the declared repository Node/pnpm versions and follow [contribution checks](docs/contributing/workflow.md), [testing](docs/contributing/testing.md) and [release procedures](docs/contributing/releasing.md). Contributions should preserve transaction correctness, evidence and package boundaries.

All 0.x releases were beta releases. Duraxis 1.0.0 establishes the first stable public APIs and persistence formats at V1. Beta storage is unsupported: use a fresh directory or S3 namespace. See the [stable format contract](docs/architecture/physical-formats.md) for rejection, recovery and future versioning rules.

## Community

Read [contributing](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md), [security policy](SECURITY.md), [support](SUPPORT.md) and [governance](GOVERNANCE.md). Use the [issue chooser](https://github.com/Joaopdiasventura/Duraxis/issues/new/choose) for public reports and questions, or support the project through [GitHub Sponsors](https://github.com/sponsors/Joaopdiasventura).
