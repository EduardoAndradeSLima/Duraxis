<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/core

Run a transactional document engine inside Node.js. Part of Duraxis, the embedded database framework for TypeScript. DuraxisDatabase, Transaction, createDatabase, defineDuraxisConfig, native query/aggregate APIs and maintenance.

Optional query optimization and adaptive retrieval are described in the [query optimization guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/queries/optimization.md).

## Installation

```bash
npm install @duraxis/core @duraxis/storage-memory
```

Requires Node.js 24.15.0+. Install compatible package versions according to their declared dependencies and peers; packages version independently.

## Quick start

```ts
import { createDatabase, defineDuraxisConfig } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
const database = await createDatabase(
  defineDuraxisConfig({ driver: () => new MemoryStorageDriver() }),
);
try {
  console.log(await database.getCollectionDefinitions());
} finally {
  await database.close();
}
```

## Integration and operating contract

[Start with the application guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/getting-started/quick-start.md). [Detailed API and operational conditions](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/core-details.md) preserve the full contract, including lifecycle, format compatibility, resource limits and recovery. [Public exports and return types](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/core-api.md) distinguish application entry points from extension APIs.

Factory-created drivers are owned by createDatabase; supplied instances are external unless closeStorage is explicit. Native relational results use aggregate/aggregateAll; entity-oriented queries retain their separate hydration semantics.

## Existing documentation anchors

Earlier section links remain mapped to the centralized detailed contract.

<a id="duraxiscore"></a>
<a id="usage"></a>
<a id="main-api"></a>
<a id="native-indexed-joins"></a>
<a id="transactional-schema-evolution"></a>
<a id="cli-project-setup"></a>
<a id="json-columns-and-field-constraints"></a>
<a id="outcome-retention-and-bounded-verification"></a>
<a id="native-relational-aggregation"></a>
<a id="index-coverage-and-execution"></a>

## 1.0.0 supported scope

This package is part of Duraxis V1, the stable, generally available embedded database framework for TypeScript and Node.js. The [stability contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/stability.md) governs supported APIs and storage compatibility. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt termination without global ownership recovery. Concurrent shared writers remain experimental. Configure `ownership: "exclusive"` explicitly for one owning runtime per namespace; interrupted exclusive ownership requires verified offline recovery. Destructive S3 GC is unavailable. Coordinate CLI and migration access with application writes.

All 0.x releases were beta releases. Duraxis 1.0.0 establishes the first stable public APIs and persistence formats at V1. Beta storage is unsupported: use a fresh directory or S3 namespace. See the [stable format contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/architecture/physical-formats.md) for rejection, recovery and future versioning rules.
