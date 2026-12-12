<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/migrations

Publish schema, transformed records and migration history together. Part of Duraxis, the embedded database framework for TypeScript. MigrationRunner, defineMigration, createSnapshot, schemaHash, checksum and schema plan/context APIs.

## Installation

```bash
npm install @duraxis/migrations @duraxis/core @duraxis/storage-memory
```

Requires Node.js 24.15.0+. Install compatible package versions according to their declared dependencies and peers; packages version independently.

## Quick start

```ts
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createDatabase, defineDuraxisConfig } from "@duraxis/core";
import { createSnapshot, checksum, defineMigration, MigrationRunner } from "@duraxis/migrations";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const database = await createDatabase(
  defineDuraxisConfig({ driver: () => new MemoryStorageDriver() }),
);
try {
  // Programmatic loaders hash the immutable executable module, including its callback.
  // The CLI supplies its normalized TS/JS identity for filesystem migration chains.
  const artifactText = await readFile(fileURLToPath(import.meta.url), "utf8");
  const definition = {
    name: "users",
    fields: { id: { type: "string" as const, primary: true } },
    indexes: [],
  };
  const migration = defineMigration({
    id: "20261203000000000_create_users",
    up(context) {
      context.schema.createCollection(definition);
    },
  });
  const runner = new MigrationRunner(database, [
    {
      migration,
      checksum: checksum(artifactText),
      snapshot: createSnapshot(migration.id, null, [definition]),
    },
  ]);
  await runner.up();
  await database.transaction((tx) => tx.insertDocument("users", { id: "user-1" }));
  assert.ok(await database.getDocument("users", "user-1"));
  console.log("Migration example passed");
} finally {
  await database.close();
}
```

## Integration and operating contract

[Start with the application guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/migrations/workflow.md). [Detailed API and operational conditions](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/migrations-details.md) preserve the full contract, including lifecycle, format compatibility, resource limits and recovery. [Public exports and return types](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/migrations-api.md) distinguish application entry points from extension APIs.

Migrations use one transaction per version. Immutable artifacts and expected snapshots are required. Coordinate incompatible writers; callbacks do not roll back external effects. Rollback needs explicit destructive authorization.

## Existing documentation anchors

Earlier section links remain mapped to the centralized detailed contract.

<a id="duraxismigrations"></a>
<a id="installation-and-programmatic-execution"></a>
<a id="context-and-schema-editing"></a>
<a id="transactions-history-concurrency-and-recovery"></a>
<a id="snapshots-comparison-and-artifact-identity"></a>
<a id="managed-scope-baseline-and-compatibility"></a>
<a id="operational-limits"></a>
<a id="cli-project-setup"></a>
<a id="json-defaults-and-constraint-evolution"></a>

## 1.0.0 supported scope

This package is part of Duraxis V1, the stable, generally available embedded database framework for TypeScript and Node.js. The [stability contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/stability.md) governs supported APIs and storage compatibility. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt termination without global ownership recovery. Concurrent shared writers remain experimental. Configure `ownership: "exclusive"` explicitly for one owning runtime per namespace; interrupted exclusive ownership requires verified offline recovery. Destructive S3 GC is unavailable. Coordinate CLI and migration access with application writes.

All 0.x releases were beta releases. Duraxis 1.0.0 establishes the first stable public APIs and persistence formats at V1. Beta storage is unsupported: use a fresh directory or S3 namespace. See the [stable format contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/architecture/physical-formats.md) for rejection, recovery and future versioning rules.
