<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/nestjs

NestJS integration for connections, injected repositories and declarative transactions. Requires Node.js 24.15.0 or newer and `@nestjs/common` and `@nestjs/core` 10, 11 or 12. Align all Nest packages to the same runtime; install `reflect-metadata` and `rxjs`, import `reflect-metadata` at bootstrap, and enable TypeScript decorators and metadata emission.

## Installation

```bash
npm install @duraxis/nestjs @duraxis/orm @duraxis/core @duraxis/storage-memory @nestjs/common @nestjs/core reflect-metadata rxjs
```

## Quick start

```ts
import "reflect-metadata";
import { Injectable, Module } from "@nestjs/common";
import { Column, Entity, PrimaryColumn, type Repository } from "@duraxis/orm";
import { DuraxisModule, InjectDuraxisRepository, Transactional } from "@duraxis/nestjs";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

@Entity("users")
class User {
  @PrimaryColumn({ type: "string" })
  id!: string;

  @Column({ type: "string", required: true })
  email!: string;
}

@Injectable()
class UserService {
  constructor(@InjectDuraxisRepository(User) private readonly users: Repository<User>) {}

  @Transactional()
  async create(id: string, email: string): Promise<void> {
    await this.users.insert({ id, email });
  }
}

@Module({
  imports: [
    DuraxisModule.forRoot({
      driver: new MemoryStorageDriver(),
      entities: [User],
      schema: { mode: "create" },
    }),
    DuraxisModule.forFeature([User]),
  ],
  providers: [UserService],
})
export class AppModule {}
```

`forRoot` registers the connection; `forFeature` makes repositories available to its module. Supply the same connection name to named connections, features, injections and `@Transactional({ connectionName })`. The decorator defaults to `default`. `forRootAsync` supports injected factories; `autoLoadEntities` aggregates feature entities for the connection.

## Transactions and lifecycle

Register transactional services as Nest class providers. `@Transactional()` supports `REQUIRED`, `REQUIRES_NEW`, `SUPPORTS`, `MANDATORY`, `NOT_SUPPORTED` and `NEVER`; `NESTED`, transaction timeout and isolation other than `DEFAULT` or `SNAPSHOT` are rejected. A participating failure can mark the shared transaction rollback-only even if its caller catches the error. Method options override class options. Decorated methods must return promises.

Transactional methods require Nest's property injection: do not invoke them in constructors or field initializers. Manually created objects, `useValue` and `useFactory` instances do not receive this injection. Lifecycle hooks can be explicitly decorated after injection. Static methods, accessors and method replacement after injection are unsupported. See the [architecture](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/architecture/engine-specification.md) and [distributed concurrency guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/transactions/distributed-specification.md) for the underlying semantics.

A supplied driver is externally owned unless `closeStorage: true`; factory-created drivers are owned by default. At shutdown, new transactions are rejected and active transactions are drained. In Nest 12, monitor hook errors: a resolved `app.close()` does not by itself prove storage cleanup succeeded. Apply migrations before application startup, stop the disk owner before opening it from a migration job, and coordinate S3 writers separately. See [CLI setup](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/cli/setup-reference.md) and [production hardening](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/operations/production-hardening.md).

## Transactional relational aggregation

Injected repositories expose the ORM's typed native aggregate query builder:

```ts
@Injectable()
class CommentService {
  constructor(@InjectDuraxisRepository(Comment) readonly comments: Repository<Comment>) {}

  @Transactional()
  async counts(diagramId: string) {
    return this.comments
      .createQueryBuilder("comment")
      .select({ nodeId: "comment.node_id" })
      .count("*", "count")
      .where("comment.fk_diagram_id", "eq", diagramId)
      .groupBy(["comment.node_id"])
      .having("count", "gte", 1)
      .orderBy("count", "DESC")
      .getRawMany();
  }
}
```

All selection, aggregate, GROUP BY, HAVING and DISTINCT steps participate in transaction-aware
builder replay. `getRawMany`, `getRawOne` and `streamRaw` resolve the repository for the
active connection and transaction. Named connection injection uses that connection's manager;
there is no fallback connection. Pending writes are visible, rollback remains effective,
and aggregate reads are allowed in read-only transactions.

Consume `streamRaw()` within the active transaction. Its iterator steps are tracked and
validate the captured transaction context, so returning an iterable from a transactional
method and iterating after commit is rejected. Early iterator return closes the underlying
query. Use `.withSignal(signal)` for cancellation. Existing REQUIRED/REQUIRES_NEW behavior
continues to determine the active physical transaction. Aggregation itself does not acquire
record locks; locking and cursors on raw relational queries are rejected.

See the Core and ORM READMEs for aggregate joins, typed aliases, null/empty-input semantics,
DISTINCT, index coverage, compensated numeric precision, resource limits and EXPLAIN.

Aggregate consumer smoke tests cover Nest 10.4.22, 11.2.9 and 12.6.3. The fixture in
`scripts/fixtures/nestjs-aggregation-smoke.mjs` exercises default/named repositories,
transaction-local reads, rollback and stream closure against installed package artifacts.
Root options use a factory to keep driver state out of Nest 10's metadata serialization,
and private registration identifiers keep independently registered modules distinct.

## Central documentation

[Application and operating guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/integrations/nestjs/introduction.md), [framework ecosystem](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/product/ecosystem.md) and [compatibility](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/compatibility.md) connect this package to Core, ORM, migrations and driver ownership. [Exact public API](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/nestjs-api.md).

## 1.0.0 supported scope

This package is part of Duraxis V1, the stable, generally available embedded database framework for TypeScript and Node.js. The [stability contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/stability.md) governs supported APIs and storage compatibility. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt termination without global ownership recovery. Concurrent shared writers remain experimental. Configure `ownership: "exclusive"` explicitly for one owning runtime per namespace; interrupted exclusive ownership requires verified offline recovery. Destructive S3 GC is unavailable. Coordinate CLI and migration access with application writes.

All 0.x releases were beta releases. Duraxis 1.0.0 establishes the first stable public APIs and persistence formats at V1. Beta storage is unsupported: use a fresh directory or S3 namespace. See the [stable format contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/architecture/physical-formats.md) for rejection, recovery and future versioning rules.
