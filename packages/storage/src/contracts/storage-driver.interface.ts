import type { StorageObject, StorageObjectInfo } from "../types/storage-object.js";
import type { WriteOptions, DeleteOptions } from "../types/storage-options.js";
import type { WriteResult, DeleteResult } from "../types/storage-result.js";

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

export interface StorageReadOptions {
  readonly signal?: AbortSignal;
  readonly maxBytes?: number;
}

export interface StorageRange {
  readonly offset: number;
  readonly length: number;
}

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

export interface StorageRangeObject extends StorageObject {
  readonly offset: number;
  readonly objectSize: number;
  readonly physicalBytesRead: number;
}

export interface StorageIterationOptions {
  readonly pageSize?: number;
  readonly signal?: AbortSignal;
}

export interface StorageInventoryObjectInfo extends StorageObjectInfo {
  readonly logicalState: "unverified";
}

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
