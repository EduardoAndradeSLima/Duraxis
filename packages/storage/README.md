# @duraxis/storage

Shared contracts and types for Duraxis storage drivers. This package does not provide persistence; it defines `StorageDriver`, conditional operations and results, metrics, `StorageError`, and key validation.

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

Use an official memory, disk, or S3 driver, or implement the contract. Core additionally requires verified bounded reads. A driver must implement object versions and conditional writes correctly for Core's transaction and concurrency guarantees. The shared conformance testkit is private to this repository. See [architecture](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/architecture.md) and [production hardening](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/production-hardening.md).
