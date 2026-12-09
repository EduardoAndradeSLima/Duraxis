import { TransactionStateError } from "../errors/transaction-state.error.js";
import { assertDigest } from "../integrity/integrity.js";
import type { StorageDriver } from "@duraxis/storage";

import type { Snapshot } from "../commit/manifest.js";
import type { ResourceScope } from "../resources/resource-manager.js";

import { StorageKeyManager } from "../security/storage-key-manager.js";

import { PrimaryIndex } from "../indexes/primary/primary-index.js";

export interface SnapshotReader {
  get(key: string): Promise<Uint8Array | null>;
}

export class ManifestSnapshotReader implements SnapshotReader {
  private readonly primary: PrimaryIndex;

  public constructor(
    storage: StorageDriver,
    private readonly snapshot: Snapshot,
    keys: StorageKeyManager,
  ) {
    this.primary = new PrimaryIndex(storage, keys);
  }

  public async get(key: string): Promise<Uint8Array | null> {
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
    keys: StorageKeyManager,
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

        if (object) keys.validateObjectKey(key);
        else keys.validateIndexNodeKey(key);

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

        if (object) keys.verifyObject(key, value.data);
        else {
          keys.validateIndexNodeKey(key);
          assertDigest(value.data, key.slice(-64));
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
