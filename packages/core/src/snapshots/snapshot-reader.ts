import type { StorageKeyManager } from "../security/storage-key-manager.js";
import {
  normalizePhysicalStorage,
  type PublicStorageContext,
} from "../physical/public-boundary.js";
import { TransactionStateError } from "../errors/transaction-state.error.js";
import { assertDigest } from "../integrity/integrity.js";
import type { StorageDriver } from "@duraxis/storage";

import type { Snapshot } from "../commit/metadata-models.js";
import type { ResourceScope } from "../resources/resource-manager.js";
import { DEFAULT_RESOURCE_LIMITS, type ResourceLimits } from "../resources/resource-manager.js";
import { parseRecordKey, type CollectionDefinition } from "../catalog/collection-schema-model.js";

import type { PhysicalStorageContext } from "../physical/contracts/physical-storage-context.js";

import { PrimaryIndex } from "../indexes/primary/primary-index.js";

export interface SnapshotReader {
  get(key: string): Promise<Uint8Array | null>;
}

export function snapshotRecordOptions(
  schema: CollectionDefinition,
  limits: Readonly<ResourceLimits>,
) {
  return {
    document: true,
    entity: schema.name,
    schema,
    maxBytes: limits.maxStorageReadBytes,
    maxDocumentBytes: limits.maxDocumentBytes,
    decoding: {
      schema,
      limits: {
        logicalDocumentBytes: limits.maxDocumentBytes,
        persistedBytes: limits.maxStorageReadBytes,
        structuralBytes: limits.maxDocumentBytes * 16 + limits.maxDocumentDepth * 128,
        structuralDepth: limits.maxDocumentDepth,
      },
    },
  };
}

export class ManifestSnapshotReader implements SnapshotReader {
  private readonly primary: PrimaryIndex;
  private readonly limits: Readonly<ResourceLimits>;

  constructor(storage: StorageDriver, snapshot: Snapshot, keys: StorageKeyManager);

  /** @internal */
  constructor(storage: StorageDriver, snapshot: Snapshot, keys: PublicStorageContext);
  /** @internal */
  constructor(
    storage: StorageDriver,
    snapshot: Snapshot,
    keys: PublicStorageContext,
    limits: Readonly<ResourceLimits>,
  );
  public constructor(
    storage: StorageDriver,
    private readonly snapshot: Snapshot,
    keys: PublicStorageContext,
    limits: Readonly<ResourceLimits> = DEFAULT_RESOURCE_LIMITS,
  ) {
    keys = normalizePhysicalStorage(keys);
    this.primary = new PrimaryIndex(storage, keys);
    this.limits = limits;
  }

  public async get(key: string): Promise<Uint8Array | null> {
    const parsed = parseRecordKey(key);
    if (parsed) {
      const reference = await this.primary.getReference(this.snapshot.manifest, key);
      if (!reference) return null;
      const schema = this.snapshot.manifest.catalog.get(parsed.collection);
      if (!schema) throw new Error(`Snapshot is missing collection schema: ${parsed.collection}`);
      return this.primary.readObject(reference, snapshotRecordOptions(schema, this.limits));
    }
    return this.primary.read(this.snapshot.manifest, key);
  }
}

export class ImmutableSnapshotCache {
  public readonly storage: StorageDriver;

  private readonly entries = new Map<string, { data: Uint8Array; version: string; size: number }>();
  private readonly reservation;
  private bytes = 0;
  private closed = false;

  public constructor(
    source: StorageDriver,
    keys: PhysicalStorageContext,
    private readonly resources: ResourceScope,
    private readonly maximum = 4 * 1024 * 1024,
  ) {
    this.reservation = resources.reserve({});

    this.storage = {
      capabilities: source.capabilities,
      ...(source.getRange ? { getRange: source.getRange.bind(source) } : {}),
      hasCached: (key) => this.entries.has(key) || source.hasCached?.(key) === true,
      put: source.put.bind(source),
      delete: source.delete.bind(source),
      list: source.list.bind(source),
      get: async (key, options) => {
        if (this.closed) throw new TransactionStateError("Transaction is closed");

        options?.signal?.throwIfAborted();

        const object = key.startsWith(keys.objectPrefix),
          node = key.startsWith(keys.indexNodePrefix);

        if (!object && !node) return source.get(key, options);

        if (object) keys.physical.references.validateObjectKey(key);
        else keys.physical.references.validateIndexNodeKey(key);

        const cached = this.entries.get(key);

        if (cached) {
          if (options?.maxBytes !== undefined && cached.data.byteLength > options.maxBytes)
            throw new Error("Immutable read exceeds configured byte limit");

          this.entries.delete(key);
          this.entries.set(key, cached);

          return this.cachedValue(cached, options?.signal);
        }

        const value = await source.get(key, options);

        if (!value) return null;

        if (object) keys.physical.references.verifyObject(key, value.data);
        else {
          keys.physical.references.validateIndexNodeKey(key);

          assertDigest(value.data, keys.physical.references.nodeDigest(key));
        }

        const size = key.length * 2 + 128 + value.data.byteLength;

        if (this.closed) throw new TransactionStateError("Transaction is closed");

        if (size <= this.maximum && !this.entries.has(key)) {
          while (this.entries.size >= 512 || this.bytes + size > this.maximum) {
            const oldest = this.entries.keys().next().value!;

            this.bytes -= this.entries.get(oldest)!.size;
            this.entries.delete(oldest);
          }

          this.reservation.resize({ workingBytes: this.bytes + size });
          this.entries.set(key, { data: new Uint8Array(value.data), version: value.version, size });
          this.bytes += size;
        }

        return value;
      },
    };
  }

  private async cachedValue(value: { data: Uint8Array; version: string }, signal?: AbortSignal) {
    const admission = this.resources.reserve({
      pendingOperations: 1,
      workingBytes: value.data.byteLength * 2,
    });

    try {
      await Promise.resolve();

      if (this.closed) throw new TransactionStateError("Transaction is closed");

      signal?.throwIfAborted();

      return Object.defineProperties(
        { data: new Uint8Array(value.data), version: value.version },
        { physicalBytesRead: { value: 0 }, physicalRequests: { value: 0 } },
      );
    } finally {
      admission.release();
    }
  }

  public dispose(): void {
    this.closed = true;
    this.entries.clear();
    this.bytes = 0;
    this.reservation.release();
  }
}
