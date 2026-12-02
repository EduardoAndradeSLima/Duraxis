# @duraxis/storage-memory

Volatile, process-local implementation of `StorageDriver` for tests and development. Data is lost when the instance is discarded or the process exits. Separate instances do not share data.

## Installation

```bash
npm install @duraxis/storage-memory
```

Requires Node.js 24.15.0 or newer. ESM, CommonJS, and TypeScript declarations are provided.

## Usage

```ts
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const storage = new MemoryStorageDriver();
await storage.put("example", new TextEncoder().encode("value"), {
  condition: { type: "if-absent" },
});
const object = await storage.get("example");
console.log(object?.version);
```

Options can bound stored bytes, entry count, and object size. The driver supplies conditional operations, bounded reads, listing and metrics. Pass the same instance to Core when sharing in-process state. See [architecture](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/architecture.md) and [production hardening](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/production-hardening.md).
