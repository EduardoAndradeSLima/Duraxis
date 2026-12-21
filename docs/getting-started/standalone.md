<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Standalone ORM

Use shared configuration and typed repositories without a framework. This complete example uses a fresh Memory driver and closes its owned resources.

## Install and run

```bash
npm install @duraxis/core @duraxis/orm @duraxis/storage-memory
npm install --save-dev typescript @types/node
```

Use the [TypeScript settings](installation.md), save the following as `src/main.ts`, compile with `npx tsc` and run `node dist/main.js`. For a generated project, start with `npx --package @duraxis/cli@latest duraxis init` and select this adoption path.

### 1. Define the model

The User and Comment decorators map TypeScript properties to validated collection fields. The composite index matches the grouped comment query.

### 2. Initialize storage and mappings

`createORM` initializes the Memory driver and entity metadata. `schema: { mode: "create" }` is suitable for this new empty example; use reviewed migrations and validation for deployed data.

### 3. Perform CRUD

The User repository inserts, reads, updates and deletes a record. `findById` returns `null` when absent. Each standalone call completes before the next operation.

### 4. Group related work

The transaction callback obtains a transaction-bound Comment repository, inserts a record and reads it back through a grouped query before commit. Throwing from the callback rolls its staged changes back.

### 5. Close and continue

`orm.close()` closes the owned database and factory-created driver. Expected output: `Standalone ORM example passed`. Try the [Workspace application](../examples/workspace.ts) for relationships.

## Complete runnable example

<!-- docs-example: standalone -->

```ts
import assert from "node:assert/strict";
import { defineDuraxisConfig } from "@duraxis/core";
import { Column, Entity, Index, PrimaryColumn, createORM } from "@duraxis/orm";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

@Entity("users")
export class User {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) email!: string;
}
@Index("document_node", [
  { property: "documentId", order: "ASC" },
  { property: "nodeId", order: "ASC" },
])
@Entity("comments")
export class Comment {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) documentId!: string;
  @Column({ type: "string", required: true }) nodeId!: string;
  @Column({ type: "string", required: true }) body!: string;
}
const config = defineDuraxisConfig({
  driver: () => new MemoryStorageDriver(),
  entities: [User, Comment],
  schema: { mode: "create" },
});
const orm = await createORM(config);
try {
  const users = orm.getRepository(User);
  await users.insert({ id: "user-1", email: "user@example.com" });
  assert.equal((await users.findById("user-1"))?.email, "user@example.com");
  await users.update("user-1", { email: "updated@example.com" });
  await orm.transaction(async (manager) => {
    const comments = manager.getRepository(Comment);
    await comments.insert({
      id: "comment-1",
      documentId: "document-1",
      nodeId: "node-1",
      body: "Review",
    });
    const rows = await comments
      .createQueryBuilder("comment")
      .select({ nodeId: "comment.nodeId" })
      .count("*", "count")
      .where("comment.documentId", "eq", "document-1")
      .groupBy(["comment.nodeId"])
      .getRawMany();
    const inferred: readonly { readonly nodeId: string | null; count: number }[] = rows;
    assert.equal(inferred[0]?.count, 1);
  });
  await users.delete("user-1");
  assert.equal(await users.count(), 0);
  console.log("Standalone ORM example passed");
} finally {
  await orm.close();
}
```

The same [executable source](../examples/standalone.ts) is compiled and run during documentation example validation. Memory data is scoped to this application. For persistence use the [Disk application](../guides/disk-applications.md) or [S3 deployment](../guides/s3-deployment.md).

## Extend the application

[Repositories](../orm/repositories.md), [indexes](../fundamentals/indexes.md), [relationships](../orm/relationships.md), [queries](../queries/query-builder.md) and [migrations](../migrations/workflow.md) build on these definitions. Validate transport input, handle [transaction errors](../transactions/error-handling.md) and preserve [lifecycle ownership](../operations/lifecycle.md).
