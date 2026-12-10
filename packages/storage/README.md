<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/storage

Shared contracts and types for Duraxis storage drivers. This package does not provide persistence; it defines `StorageDriver`, conditional operations and results, metrics, `StorageError`, and key validation.

Optional query optimization and adaptive retrieval are described in the [query optimization guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/queries/optimization.md).

## Installation

```bash
npm install @duraxis/storage
```

Requires Node.js 24.15.0 or newer. ESM, CommonJS, and TypeScript declarations are provided.

## Usage

```ts
import type { StorageDriver } from "@duraxis/storage";

export async function readUtf8(storage: StorageDriver, key: string): Promise<string | null> {
  const object = await storage.get(key);
  return object ? new TextDecoder().decode(object.data) : null;
}
```

Use an official memory, disk, or S3 driver, or implement the contract. Core additionally requires verified bounded reads. A driver must implement object versions and conditional writes correctly for Core's transaction and concurrency guarantees. The shared conformance testkit is private to this repository. See [architecture](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/architecture/engine-specification.md) and [production hardening](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/operations/production-hardening.md).

## Mutable input ownership

Built-in adapters accept a byte snapshot and scalar condition snapshot when `put` or `delete`
is called, before the first asynchronous suspension. The caller may mutate its buffer or
condition after the call returns. Admission and byte limits apply before copying. Returned data
belongs to the caller. SharedArrayBuffer-backed inputs are rejected because copying shared
memory does not establish an atomic snapshot. Applications must synchronize shared memory and
copy it to an ordinary Uint8Array before submission. Configuration is captured at construction;
AbortSignal remains a live cancellation source. Streaming iteration options are consumed when
the iterator begins.

## Central documentation

[Application and operating guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/storage/custom-drivers.md), [framework ecosystem](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/product/ecosystem.md) and [compatibility](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/compatibility.md) connect this package to Core, ORM, migrations and driver ownership. [Exact public API](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/storage-api.md).

## 1.0.0 supported scope

This package is part of Duraxis V1, the stable, generally available embedded database framework for TypeScript and Node.js. The [stability contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/stability.md) governs supported APIs and storage compatibility. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt termination without global ownership recovery. Concurrent shared writers remain experimental. Configure `ownership: "exclusive"` explicitly for one owning runtime per namespace; interrupted exclusive ownership requires verified offline recovery. Destructive S3 GC is unavailable. Coordinate CLI and migration access with application writes.

All 0.x releases were beta releases. Duraxis 1.0.0 establishes the first stable public APIs and persistence formats at V1. Beta storage is unsupported: use a fresh directory or S3 namespace. See the [stable format contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/architecture/physical-formats.md) for rejection, recovery and future versioning rules.
