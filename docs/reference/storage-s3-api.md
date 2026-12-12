<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/storage-s3 API reference

Generated from public exports at the documentation baseline. Application entry points are marked separately from engine/extension types. Signatures retain options and return types; follow linked adoption and lifecycle guidance before using low-level exports. Receive Transaction from a database callback rather than constructing it manually; QueryContext, planners, mappers and ownership internals are extension surfaces. Native getters are shown as accessors and static factories remain static.

## OwnershipInspection

Engine/extension or supporting type. [Declaration](../../packages/storage-s3/src/runtime-ownership.ts).

```ts
export interface OwnershipInspection {
  readonly state: "active" | "released" | "shared";
  readonly namespace: string;
  readonly version: string;
}
```

## OwnershipRecoveryOptions

Engine/extension or supporting type. [Declaration](../../packages/storage-s3/src/s3-storage.driver.ts).

```ts
export interface OwnershipRecoveryOptions {
  readonly expectedVersion: string;
  readonly signal?: AbortSignal;
  /** Confirms the old runtime is stopped, isolated, cannot restart and has no outstanding writes. */
  readonly confirmOffline: boolean;
  /** Must verify the database's integrity, history and relevant transaction outcomes using this read-only storage. */
  readonly validate: (storage: StorageDriver) => Promise<void>;
}
```

## S3OwnershipMode

Engine/extension or supporting type. [Declaration](../../packages/storage-s3/src/s3-storage.options.ts).

```ts
export type S3OwnershipMode = "exclusive" | "shared";
```

## S3OwnershipRecovery

Engine/extension or supporting type. [Declaration](../../packages/storage-s3/src/s3-storage.driver.ts).

```ts
class S3OwnershipRecovery {
  #reader: S3StorageDriver;
  #client: S3Client;
  #ownership: RuntimeOwnership;
  #shared: boolean;
  #pending: Set<Promise<unknown>>;
  #bucket: string;
  #dataPrefix: string;
  #timeoutMs: number;
  #closing: boolean;
  #operation: Promise<void>;
  #verifying: boolean;
  #close: Promise<void>;
  constructor(options: S3StorageDriverOptions);
  inspect(): Promise<OwnershipInspection>;
  recover(options: OwnershipRecoveryOptions): Promise<void>;
  validate(
    options: Pick<OwnershipRecoveryOptions, "expectedVersion" | "validate" | "signal">,
  ): Promise<void>;
  close(): Promise<void>;
}
```

## S3StorageDriver

Application API. [Declaration](../../packages/storage-s3/src/s3-storage.driver.ts).

```ts
class S3StorageDriver implements StorageDriver {
  capabilities: {
    readonly boundedReads: true;
    readonly singleRuntime: boolean;
    readonly maxReadAttempts: number;
    readonly costProfile: "s3";
    readonly authenticatedRanges: true;
  };
  #ownership: RuntimeOwnership;
  #options: S3StorageDriverOptions;
  #recoveryReadOnly: boolean;
  #maxObjectBytes: number;
  #maxPendingOperations: number;
  #client: S3Client;
  #bucket: string;
  #prefix: string;
  #readAttempts: number;
  #requestTimeoutMs: number;
  #metrics: MutableMetrics;
  #bufferBytes: number;
  #bufferWaiters: Set<() => void>;
  #closing: boolean;
  #active: number;
  #drain: () => void;
  #closePromise: Promise<void>;
  constructor(options: S3StorageDriverOptions);
  ownershipRecovery(): S3OwnershipRecovery;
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
  iterateInventory(
    prefix: string,
    options?: { readonly pageSize?: number; readonly signal?: AbortSignal },
  ): AsyncIterable<StorageInventoryObjectInfo>;
  iterate(
    prefix: string,
    options?: { readonly pageSize?: number; readonly signal?: AbortSignal },
  ): AsyncIterable<StorageObjectInfo>;
  list(prefix: string): Promise<readonly StorageObjectInfo[]>;
  close(): Promise<void>;
}
```

## S3StorageDriverOptions

Engine/extension or supporting type. [Declaration](../../packages/storage-s3/src/s3-storage.options.ts).

```ts
export interface S3StorageDriverOptions {
  readonly bucket: string;
  readonly ownership?: S3OwnershipMode;
  readonly recoveryReadOnly?: boolean;
  readonly prefix?: string;
  readonly maxObjectBytes?: number;
  readonly maxPendingOperations?: number;
  readonly requestTimeoutMs?: number;
  readonly client?: {
    readonly region?: string;
    readonly endpoint?: string;
    readonly forcePathStyle?: boolean;
    readonly credentials?: {
      readonly accessKeyId: string;
      readonly secretAccessKey: string;
      readonly sessionToken?: string;
    };
    readonly maxAttempts?: number;
  };
}
```
