<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Memory Storage

Create one MemoryStorageDriver per fixture or independent database. It is volatile and process-local. maxStoredBytes, maxEntries and maxObjectBytes bound retained objects. Data remains available when reopening Core against the same live driver instance, but disappears when that memory is released. It is not shared persistence between CLI invocations. See [Memory testing](../guides/memory-testing.md) and the [storage API](../reference/storage-memory-api.md).

## Create and close a test database

```ts
import { createDatabase, defineDuraxisConfig } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const database = await createDatabase(
  defineDuraxisConfig({ driver: () => new MemoryStorageDriver() }),
);
try {
  await database.defineCollection({
    name: "users",
    fields: { id: { type: "string", primary: true } },
    indexes: [],
  });
  await database.transaction((tx) => tx.insertDocument("users", { id: "u1" }));
  console.log(await database.getDocument("users", "u1")); // a document
} finally {
  await database.close();
}
```

A factory-created driver belongs to the database returned by `createDatabase`. A caller-supplied instance is externally owned unless configured otherwise. Use a fresh instance per test to prevent data leaking between fixtures. The complete [Core example](../examples/core.ts) executes this lifecycle; [Disk](disk.md) provides persistence across process restarts.
