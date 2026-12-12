<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/orm

Entity mapping, repositories, queries, relations and transactions on `@duraxis/core`. Requires Node.js 24.15.0 or newer and a storage driver.

Optional query optimization and adaptive retrieval are described in the [query optimization guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/queries/optimization.md).

## Joined queries

```ts
const diagrams = await diagramRepository
  .createQueryBuilder("diagram")
  .innerJoinAndSelect("diagram.owner", "owner")
  .leftJoinAndSelect("diagram.comments", "comment")
  .leftJoinAndSelect("comment.author", "author")
  .where("owner.active", "eq", true)
  .orderBy("diagram.createdAt", "DESC")
  .limit(20)
  .getMany();
```

Aliases, relationship paths, properties and comparison values are typed. Joins are immutable and composable; `innerJoin` and `leftJoin` filter without selecting relationships. All relationship kinds, including junction collections, execute through Core joins. Repository `relations` options use the same infrastructure. Counts and limits apply to distinct roots and pages retain complete selected collections. The public `RelationLoader` API has been removed. See [native joins](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/queries/join-specification.md) for explicit equality joins, projection, cursor ordering, locking restrictions and resource limits.

## Installation

```bash
npm install @duraxis/orm @duraxis/core @duraxis/storage-memory
```

Enable TypeScript's `experimentalDecorators` and `emitDecoratorMetadata` options.

## Quick start

```ts
import { DuraxisDatabase } from "@duraxis/core";
import { Column, DuraxisORM, Entity, PrimaryColumn } from "@duraxis/orm";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

@Entity("users")
class User {
  @PrimaryColumn({ type: "string" })
  id!: string;

  @Column({ type: "string", required: true })
  email!: string;
}

const database = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
const orm = new DuraxisORM({
  database,
  entities: [User],
  schema: { mode: "create" },
  closeDatabase: true,
});

await orm.initialize();
const users = orm.getRepository(User);
await users.insert({ id: "1", email: "user@example.com" });
const user = await users.findById("1");
await orm.close();
```

Initialize the ORM before obtaining a repository. Memory storage is volatile. `closeDatabase: true` closes the database when the ORM closes; driver ownership is configured separately.

## API and configuration

- `Entity`, `Column`, `PrimaryColumn`, `Index` and relation decorators define mappings.
- `DuraxisORM`, repositories and query builders provide reads and mutations; `orm.transaction` supplies transaction-scoped repositories.
- `createORM` accepts shared configuration. Explicit entities override discovery; discovery rejects missing entities by default. Named connections require explicit discovery boundaries.
- `exportSchema` produces normalized schema definitions for migrations. `create` creates missing structures; `validate` checks existing schema; `validate-managed` also rejects unexpected indexes in managed collections. None automatically runs migrations.

JSON columns accept standard JSON values, reject unsafe or unsupported JavaScript values, and update as whole values. They cannot be keys, indexes, scalar filters or sort fields. Constraints and defaults are validated by Core. For details see [document validation](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/orm/document-validation-specification.md), [configuration](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/cli/setup-reference.md), and [production hardening](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/operations/production-hardening.md).

## Typed relational queries and aggregates

Object-form `select()` produces aliased raw records. Array-form entity projection remains
available for `getMany()` and `getOne()`. Raw queries execute in Core without hydration:

```ts
const rows = await repository
  .createQueryBuilder("comment")
  .select({ nodeId: "comment.node_id" })
  .count("*", "count")
  .where("comment.fk_diagram_id", "eq", diagramId)
  .groupBy(["comment.node_id"])
  .getRawMany();
// readonly { readonly nodeId: string | null; count: number }[]

const revenue = await transactions
  .createQueryBuilder("transaction")
  .select({ customerId: "transaction.customerId" })
  .count("*", "total")
  .sum("transaction.amount", "revenue")
  .avg("transaction.amount", "average")
  .groupBy(["transaction.customerId"])
  .having("revenue", "gte", 1000)
  .orderBy("revenue", "DESC")
  .limit(10)
  .getRawMany();
```

Use `addSelect`, `countDistinct`, `min`, `max`, `addGroupBy`, `andHaving`, `orHaving`,
`distinct`, `getRawOne`, and `streamRaw` to compose further queries. Every operation returns
an independent builder. Output aliases are inferred, and duplicate aliases are rejected
statically where possible and at execution. Numeric aggregates accept only numeric paths.
COUNT returns `number`; SUM/AVG return `number | null`; field projections and MIN/MAX preserve
supported property types with nullability. Primary keys are valid relational arguments.
Qualified join paths preserve their scalar types; unmatched LEFT JOIN values become null.

```ts
for await (const row of repository
  .createQueryBuilder("c")
  .select({ node: "c.node_id" })
  .distinct()
  .streamRaw())
  console.log(row.node);

await orm.transaction(async (manager) => {
  const current = manager.getRepository(Comment);
  await current.save(comment);
  return current.createQueryBuilder().count("*", "count").getRawOne();
});
```

JOINs retain relational multiplication for raw aggregation, including multiple to-many joins.
HAVING and ORDER BY use selected output aliases. Raw records have no entity hydration or
synthetic IDs. `getCount()` retains its distinct-root semantics on joined entity queries;
native `.count("*", "rows").getRawOne()` counts relational input rows instead. Eligible
repository counts use the native primary/index-only paths.

The Core aggregation documentation describes null/empty-input semantics, compensated
floating-point arithmetic, index coverage, memory budgets, cancellation, EXPLAIN and metrics.
Hash grouping and distinct sets can throw `ResourceExhaustedError`; streaming avoids retaining
input rows but upstream sorting or joins may retain bounded buffers. Raw queries do not
support entity projection, locking or cursors. Consume transaction-bound streams before the
transaction closes.

Joined `getCount()` routes through native COUNT DISTINCT on the root identifier, preserving
root-entity counts while allowing covered root and target access. Its distinct state is
resource-bounded. Explicit raw COUNT(*) continues to count multiplied relational rows.

## Central documentation

[Application and operating guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/orm/introduction.md), [framework ecosystem](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/product/ecosystem.md) and [compatibility](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/compatibility.md) connect this package to Core, ORM, migrations and driver ownership. [Exact public API](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/orm-api.md).

## 1.0.0 supported scope

This package is part of Duraxis V1, the stable, generally available embedded database framework for TypeScript and Node.js. The [stability contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/stability.md) governs supported APIs and storage compatibility. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt termination without global ownership recovery. Concurrent shared writers remain experimental. Configure `ownership: "exclusive"` explicitly for one owning runtime per namespace; interrupted exclusive ownership requires verified offline recovery. Destructive S3 GC is unavailable. Coordinate CLI and migration access with application writes.

All 0.x releases were beta releases. Duraxis 1.0.0 establishes the first stable public APIs and persistence formats at V1. Beta storage is unsupported: use a fresh directory or S3 namespace. See the [stable format contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/architecture/physical-formats.md) for rejection, recovery and future versioning rules.
