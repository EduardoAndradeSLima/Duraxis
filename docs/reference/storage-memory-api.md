<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/storage-memory API reference

Generated from public exports at the documentation baseline. Application entry points are marked separately from engine/extension types. Signatures retain options and return types; follow linked adoption and lifecycle guidance before using low-level exports. Receive Transaction from a database callback rather than constructing it manually; QueryContext, planners, mappers and ownership internals are extension surfaces. Native getters are shown as accessors and static factories remain static.

## MemoryStorageDriver

Application API. [Declaration](../../packages/storage-memory/src/memory-storage.driver.ts).

```ts
class MemoryStorageDriver implements StorageDriver {
  capabilities: Readonly<{ boundedReads: true; costProfile: "memory"; authenticatedRanges: true }>;
  constructor(options?: MemoryStorageOptions);
  getResourceUsage(): { storedBytes: number; entries: number };
  get(
    key: string,
    options?: { readonly signal?: AbortSignal; readonly maxBytes?: number },
  ): Promise<StorageObject | null>;
  getRange(
    key: string,
    range: StorageRange,
    options: StorageRangeReadOptions,
  ): Promise<StorageRangeObject | null>;
  put(key: string, data: Uint8Array, options: WriteOptions): Promise<WriteResult>;
  delete(key: string, options: DeleteOptions): Promise<DeleteResult>;
  verifyExclusiveOwnership(): Promise<void>;
  iterate(
    prefix: string,
    options?: { readonly pageSize?: number; readonly signal?: AbortSignal },
  ): AsyncIterable<StorageObjectInfo>;
  list(prefix: string): Promise<readonly StorageObjectInfo[]>;
  getMetrics(): Readonly<StorageDriverMetrics>;
}
```

## MemoryStorageOptions

Engine/extension or supporting type. [Declaration](../../packages/storage-memory/src/memory-storage.driver.ts).

```ts
export interface MemoryStorageOptions {
  readonly maxStoredBytes?: number;
  readonly maxEntries?: number;
  readonly maxObjectBytes?: number;
}
```
