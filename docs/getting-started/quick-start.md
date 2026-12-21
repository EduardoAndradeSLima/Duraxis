<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Core quick start

Create, query and transact on document collections. This complete example uses a fresh Memory driver and closes its owned resources.

## Install and run

```bash
npm install @duraxis/core @duraxis/storage-memory
npm install --save-dev typescript @types/node
```

Use the [TypeScript settings](installation.md), save the following as `src/main.ts`, compile with `npx tsc` and run `node dist/main.js`. For a generated project, start with `npx --package @duraxis/cli@latest duraxis init` and select this adoption path.

### 1. Initialize the engine

The configuration supplies a Memory driver factory. `createDatabase` owns that factory-created driver. The collection declares its identity and validates available capacity.

### 2. Write and read

The first transaction inserts the project. `getDocument` returns the record or `null`; the assertion checks the result after the update.

### 3. Update within a transaction

The second transaction updates the same identity. The default optimistic transaction checks its observed dependencies before publication. Delete the record in a final transaction and confirm that a later read returns null. For contested capacity, see the separate [reservation example](../guides/reservations.md).

### 4. Close and continue

The `finally` block closes owned resources. The expected output is `Core example passed`. See the [Disk reopening example](../examples/disk.ts) for persistent storage.

## Complete runnable example

<!-- docs-example: core -->

```ts
import assert from "node:assert/strict";
import { createDatabase, defineDuraxisConfig } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const config = defineDuraxisConfig({ driver: () => new MemoryStorageDriver() });
const database = await createDatabase(config);
try {
  await database.defineCollection({
    name: "projects",
    fields: {
      id: { type: "string", primary: true },
      available: { type: "number", required: true, integer: true, min: 0 },
    },
    indexes: [],
  });
  await database.transaction(async (tx) => {
    await tx.insertDocument("projects", { id: "project-1", available: 3 });
  });
  const first = await database.getDocument("projects", "project-1");
  assert.equal(first?.available, 3);
  await database.transaction(async (tx) => {
    await tx.updateDocument("projects", "project-1", { available: 2 });
  });
  assert.equal((await database.getDocument("projects", "project-1"))?.available, 2);
  const counts = await database.aggregateAll({
    collection: "projects",
    relational: { select: [{ type: "aggregate", function: "count", field: "*", alias: "count" }] },
  });
  assert.equal(counts[0]?.count, 1);
  await database.transaction(async (tx) => {
    await tx.deleteDocument("projects", "project-1");
  });
  assert.equal(await database.getDocument("projects", "project-1"), null);
  console.log("Core example passed");
} finally {
  await database.close();
}
```

The same [executable source](../examples/core.ts) is compiled and run during documentation example validation. Memory data is scoped to this application. For persistence use the [Disk application](../guides/disk-applications.md) or [S3 deployment](../guides/s3-deployment.md).

## Extend the application

[Repositories](../orm/repositories.md), [indexes](../fundamentals/indexes.md), [relationships](../orm/relationships.md), [queries](../queries/query-builder.md) and [migrations](../migrations/workflow.md) build on these definitions. Validate transport input, handle [transaction errors](../transactions/error-handling.md) and preserve [lifecycle ownership](../operations/lifecycle.md).
