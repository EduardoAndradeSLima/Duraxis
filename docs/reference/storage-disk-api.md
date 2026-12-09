<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/storage-disk API reference

Generated from public exports at the documentation baseline. Application entry points are marked separately from engine/extension types. Signatures retain options and return types; follow linked adoption and lifecycle guidance before using low-level exports. Receive Transaction from a database callback rather than constructing it manually; QueryContext, planners, mappers and ownership internals are extension surfaces. Native getters are shown as accessors and static factories remain static.

## AsyncDiskStorageDriver

Application API. [Declaration](../../packages/storage-disk/src/async-disk-storage.driver.ts).

```ts
class AsyncDiskStorageDriver implements StorageDriver {
  capabilities: Readonly<{ boundedReads: true; costProfile: "disk"; authenticatedRanges: true }>;
  static open(options: AsyncDiskStorageOptions): Promise<AsyncDiskStorageDriver>;
  static recoverAbandonedOwnership(options: RecoverOwnershipOptions): Promise<void>;
  get durability(): DiskDurabilityCapabilities;
  getMetrics(): Readonly<StorageDriverMetrics>;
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
  compact(): Promise<void>;
  close(): Promise<void>;
}
```

## AsyncDiskStorageOptions

Engine/extension or supporting type. [Declaration](../../packages/storage-disk/src/async-disk-storage.driver.ts).

```ts
export interface AsyncDiskStorageOptions {
  readonly directory: string;
  readonly requireDirectorySync?: boolean;
  readonly ownershipRecovery?: OwnershipRecoveryOptions;
  readonly maxKeyBytes?: number;
  readonly maxObjectBytes?: number;
  readonly maxJournalBytes?: number;
  readonly maxMetadataBytes?: number;
  readonly maxQueuedOperations?: number;
  readonly maxQueuedBytes?: number;
  readonly nodeCacheHint?: number;
  readonly faultInjector?: (
    point: DiskFaultPoint,
    context: DiskFaultContext,
  ) => void | Promise<void>;
}
```

## DiskDurabilityCapabilities

Engine/extension or supporting type. [Declaration](../../packages/storage-disk/src/async-disk-storage.driver.ts).

```ts
export interface DiskDurabilityCapabilities {
  readonly fileDataSync: true;
  readonly directoryEntrySync: boolean;
  readonly ownership: "exclusive-directory";
  readonly processCrashRecovery: true;
  readonly powerLossGuarantee: "filesystem-dependent" | "unsupported";
  readonly synchronizationProtocol: "file-and-directory-sync" | "file-sync-only";
}
```

## DiskFaultContext

Engine/extension or supporting type. [Declaration](../../packages/storage-disk/src/async-disk-storage.driver.ts).

```ts
export interface DiskFaultContext {
  readonly operation: "put" | "delete" | "compact" | "initialize";
  readonly key?: string;
}
```

## DiskFaultPoint

Engine/extension or supporting type. [Declaration](../../packages/storage-disk/src/async-disk-storage.driver.ts).

```ts
export type DiskFaultPoint =
  | "after-directory-create"
  | "after-directory-sync"
  | "after-compaction-sync"
  | "after-previous-journal-rename"
  | "after-previous-journal-sync"
  | "after-current-journal-rename"
  | "after-object-sync"
  | "after-object-publish"
  | "after-object-directory-sync"
  | "after-journal-write"
  | "after-journal-sync"
  | "after-journal-rotation";
```

## OwnershipRecoveryOptions

Engine/extension or supporting type. [Declaration](../../packages/storage-disk/src/ownership.ts).

```ts
export interface OwnershipRecoveryOptions {
  readonly mode: "manual" | "dead-process";
  readonly applicationId?: string;
}
```

## RecoverOwnershipOptions

Engine/extension or supporting type. [Declaration](../../packages/storage-disk/src/ownership.ts).

```ts
export interface RecoverOwnershipOptions {
  readonly directory: string;
  readonly confirmation: typeof OWNERSHIP_CONFIRMATION;
}
```
