<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/storage API reference

Generated from public exports at the documentation baseline. Application entry points are marked separately from engine/extension types. Signatures retain options and return types; follow linked adoption and lifecycle guidance before using low-level exports. Receive Transaction from a database callback rather than constructing it manually; QueryContext, planners, mappers and ownership internals are extension surfaces. Native getters are shown as accessors and static factories remain static.

## assertStorageData

Engine/extension or supporting type. [Declaration](../../packages/storage/src/types/storage-options.ts).

```ts
function assertStorageData(value: unknown): asserts value is Uint8Array;
```

## assertStorageKey

Engine/extension or supporting type. [Declaration](../../packages/storage/src/utils/assert-storage-key.ts).

```ts
function assertStorageKey(key: string): void;
```

## assertWriteCondition

Engine/extension or supporting type. [Declaration](../../packages/storage/src/types/storage-options.ts).

```ts
function assertWriteCondition(value: unknown): asserts value is WriteCondition;
```

## captureStorageRange

Engine/extension or supporting type. [Declaration](../../packages/storage/src/utils/storage-range.ts).

```ts
function captureStorageRange(
  range: StorageRange,
  options: StorageRangeReadOptions,
): { range: StorageRange; options: StorageRangeReadOptions };
```

## captureWriteCondition

Engine/extension or supporting type. [Declaration](../../packages/storage/src/types/storage-options.ts).

```ts
function captureWriteCondition(value: unknown): WriteCondition;
```

## DeleteOptions

Engine/extension or supporting type. [Declaration](../../packages/storage/src/types/storage-options.ts).

```ts
export interface DeleteOptions {
  readonly condition: WriteCondition;
}
```

## DeleteResult

Engine/extension or supporting type. [Declaration](../../packages/storage/src/types/storage-result.ts).

```ts
export type DeleteResult =
  | {
      readonly success: true;
    }
  | {
      readonly success: false;
      readonly reason: "conflict";
    };
```

## storageDataView

Engine/extension or supporting type. [Declaration](../../packages/storage/src/types/storage-options.ts).

```ts
function storageDataView(value: unknown): Uint8Array;
```

## StorageDriver

Application API. [Declaration](../../packages/storage/src/contracts/storage-driver.interface.ts).

```ts
export interface StorageDriver {
  readonly capabilities?: {
    readonly boundedReads: boolean;
    readonly singleRuntime?: boolean;
    readonly costProfile?: "memory" | "disk" | "s3";
    readonly authenticatedRanges?: boolean;
    readonly maxReadAttempts?: number;
  };
  getRange?(
    key: string,
    range: StorageRange,
    options: StorageRangeReadOptions,
  ): Promise<StorageRangeObject | null>;
  /** Synchronous cache observation only; never initiates I/O. */
  hasCached?(key: string): boolean;
  iterate?(prefix: string, options?: StorageIterationOptions): AsyncIterable<StorageObjectInfo>;
  iterateInventory?(
    prefix: string,
    options?: StorageIterationOptions,
  ): AsyncIterable<StorageInventoryObjectInfo>;
  verifyExclusiveOwnership?(): Promise<void>;
  get(key: string, options?: StorageReadOptions): Promise<StorageObject | null>;
  put(key: string, data: Uint8Array, options: WriteOptions): Promise<WriteResult>;
  delete(key: string, options: DeleteOptions): Promise<DeleteResult>;
  list(prefix: string): Promise<readonly StorageObjectInfo[]>;
  close?(): Promise<void>;
  getMetrics?(): Readonly<StorageDriverMetrics>;
}
```

## StorageDriverMetrics

Engine/extension or supporting type. [Declaration](../../packages/storage/src/contracts/storage-driver.interface.ts).

```ts
export interface StorageDriverMetrics {
  readonly reads: number;
  readonly writes: number;
  readonly deletes: number;
  readonly lists: number;
  readonly bytesRead: number;
  readonly bytesWritten: number;
  readonly synchronizationWaitMs: number;
  readonly cleanupFailures?: number;
  readonly fileSyncs?: number;
  readonly directorySyncs?: number;
}
```

## StorageError

Engine/extension or supporting type. [Declaration](../../packages/storage/src/errors/storage.error.ts).

```ts
class StorageError extends Error {
  constructor(message: string, code: StorageErrorCode, options?: ErrorOptions);
}
```

## StorageErrorCode

Engine/extension or supporting type. [Declaration](../../packages/storage/src/errors/storage.error.ts).

```ts
export type StorageErrorCode =
  | "INVALID_KEY"
  | "UNAVAILABLE"
  | "TIMEOUT"
  | "ACCESS_DENIED"
  | "CORRUPTION"
  | "CLOSED"
  | "OWNERSHIP_CONFLICT"
  | "RESOURCE_LIMIT"
  | "OUTCOME_UNKNOWN"
  | "UNKNOWN";
```

## StorageInventoryObjectInfo

Engine/extension or supporting type. [Declaration](../../packages/storage/src/contracts/storage-driver.interface.ts).

```ts
export interface StorageInventoryObjectInfo extends StorageObjectInfo {
  readonly logicalState: "unverified";
}
```

## StorageIterationOptions

Engine/extension or supporting type. [Declaration](../../packages/storage/src/contracts/storage-driver.interface.ts).

```ts
export interface StorageIterationOptions {
  readonly pageSize?: number;
  readonly signal?: AbortSignal;
}
```

## StorageObject

Engine/extension or supporting type. [Declaration](../../packages/storage/src/types/storage-object.ts).

```ts
export interface StorageObject {
  readonly physicalRequests?: number;
  readonly physicalBytesRead?: number;
  readonly data: Uint8Array;
  readonly version: string;
}
```

## StorageObjectInfo

Engine/extension or supporting type. [Declaration](../../packages/storage/src/types/storage-object.ts).

```ts
export interface StorageObjectInfo {
  readonly key: string;
  readonly version: string;
  readonly createdAt: number;
}
```

## StorageRange

Engine/extension or supporting type. [Declaration](../../packages/storage/src/contracts/storage-driver.interface.ts).

```ts
export interface StorageRange {
  readonly offset: number;
  readonly length: number;
}
```

## StorageRangeObject

Engine/extension or supporting type. [Declaration](../../packages/storage/src/contracts/storage-driver.interface.ts).

```ts
export interface StorageRangeObject extends StorageObject {
  readonly offset: number;
  readonly objectSize: number;
  readonly physicalBytesRead: number;
}
```

## StorageRangeReadOptions

Engine/extension or supporting type. [Declaration](../../packages/storage/src/contracts/storage-driver.interface.ts).

```ts
/** The digest must originate from an authenticated immutable reference/directory. */
export interface StorageRangeReadOptions extends StorageReadOptions {
  readonly expectedDigest?: string;
  /** Authenticated selected subranges; intervening coalesced gap bytes are opaque. */
  readonly segments?: readonly {
    readonly offset: number;
    readonly length: number;
    readonly digest: string;
  }[];
  readonly expectedVersion?: string;
}
```

## StorageReadOptions

Engine/extension or supporting type. [Declaration](../../packages/storage/src/contracts/storage-driver.interface.ts).

```ts
export interface StorageReadOptions {
  readonly signal?: AbortSignal;
  readonly maxBytes?: number;
}
```

## verifyStorageRange

Engine/extension or supporting type. [Declaration](../../packages/storage/src/utils/storage-range.ts).

```ts
function verifyStorageRange(
  data: Uint8Array,
  range: StorageRange,
  options: StorageRangeReadOptions,
  version: string,
  size: number,
): void;
```

## WriteCondition

Engine/extension or supporting type. [Declaration](../../packages/storage/src/types/storage-options.ts).

```ts
export type WriteCondition =
  | {
      readonly type: "if-absent";
    }
  | {
      readonly type: "if-version";
      readonly version: string;
    };
```

## WriteOptions

Engine/extension or supporting type. [Declaration](../../packages/storage/src/types/storage-options.ts).

```ts
export interface WriteOptions {
  readonly condition: WriteCondition;
}
```

## WriteResult

Engine/extension or supporting type. [Declaration](../../packages/storage/src/types/storage-result.ts).

```ts
export type WriteResult =
  | {
      readonly success: true;
      readonly version: string;
    }
  | {
      readonly success: false;
      readonly reason: "conflict";
    };
```
