# @duraxis/orm

Entity mapping, repositories, queries, relations and transactions on `@duraxis/core`. Requires Node.js 24.15.0 or newer and a storage driver.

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

Aliases, relationship paths, properties and comparison values are typed. Joins are immutable and composable; `innerJoin` and `leftJoin` filter without selecting relationships. All relationship kinds, including junction collections, execute through Core joins. Repository `relations` options use the same infrastructure. Counts and limits apply to distinct roots and pages retain complete selected collections. The public `RelationLoader` API has been removed. See [native joins](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/batched-index-joins.md) for explicit equality joins, projection, cursor ordering, locking restrictions and resource limits.

## Installation

````bash
npm install @duraxis/orm @duraxis/core @duraxis/storage-memory
``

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
````

Initialize the ORM before obtaining a repository. Memory storage is volatile. `closeDatabase: true` closes the database when the ORM closes; driver ownership is configured separately.

## API and configuration

- `Entity`, `Column`, `PrimaryColumn`, `Index` and relation decorators define mappings.
- `DuraxisORM`, repositories and query builders provide reads and mutations; `orm.transaction` supplies transaction-scoped repositories.
- `createORM` accepts shared configuration. Explicit entities override discovery; discovery rejects missing entities by default. Named connections require explicit discovery boundaries.
- `exportSchema` produces normalized schema definitions for migrations. `create` creates missing structures; `validate` checks existing schema; `validate-managed` also rejects unexpected indexes in managed collections. None automatically runs migrations.

JSON columns accept standard JSON values, reject unsafe or unsupported JavaScript values, and update as whole values. They cannot be keys, indexes, scalar filters or sort fields. Constraints and defaults are validated by Core. For details see [document validation](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/document-validation.md), [configuration](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/cli-setup.md), and [production hardening](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/production-hardening.md).
