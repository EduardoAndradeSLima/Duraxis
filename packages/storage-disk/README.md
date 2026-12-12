<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/storage-disk

Persist self-contained services using exclusively owned local storage. Part of Duraxis, the embedded database framework for TypeScript. AsyncDiskStorageDriver.open, recoverAbandonedOwnership, conditional operations, durability and ownership option types.

Optional query optimization and adaptive retrieval are described in the [query optimization guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/queries/optimization.md).

## Installation

```bash
npm install @duraxis/core @duraxis/storage-disk
```

Requires Node.js 24.15.0+. Install compatible package versions according to their declared dependencies and peers; packages version independently.

## Quick start

```ts
import { AsyncDiskStorageDriver } from "@duraxis/storage-disk";
const storage = await AsyncDiskStorageDriver.open({ directory: "./data/duraxis" });
try {
  console.log(storage.durability);
} finally {
  await storage.close();
}
```

## Integration and operating contract

[Start with the application guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/storage/disk.md). [Detailed API and operational conditions](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/disk-details.md) preserve the full contract, including lifecycle, format compatibility, resource limits and recovery. [Public exports and return types](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/storage-disk-api.md) distinguish application entry points from extension APIs.

Use a trusted local directory with exclusive ownership and await close. Recovery guards fail closed; manual intervention requires verified exclusive access. Directory sync capability does not certify hardware power-loss behavior. Old physical layouts need the documented export/upgrade procedure.

## Existing documentation anchors

Earlier section links remain mapped to the centralized detailed contract.

<a id="duraxisstorage-disk"></a>
<a id="basic-use"></a>
<a id="exclusive-directory-ownership"></a>
<a id="recovery-modes"></a>
<a id="supported-environments-and-limitations"></a>
<a id="nestjs-factory-integration"></a>
<a id="operational-notes"></a>
<a id="persistence-and-bounded-reads"></a>

## 1.0.0 supported scope

This package is part of Duraxis V1, the stable, generally available embedded database framework for TypeScript and Node.js. The [stability contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/stability.md) governs supported APIs and storage compatibility. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt termination without global ownership recovery. Concurrent shared writers remain experimental. Configure `ownership: "exclusive"` explicitly for one owning runtime per namespace; interrupted exclusive ownership requires verified offline recovery. Destructive S3 GC is unavailable. Coordinate CLI and migration access with application writes.

All 0.x releases were beta releases. Duraxis 1.0.0 establishes the first stable public APIs and persistence formats at V1. Beta storage is unsupported: use a fresh directory or S3 namespace. See the [stable format contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/architecture/physical-formats.md) for rejection, recovery and future versioning rules.
