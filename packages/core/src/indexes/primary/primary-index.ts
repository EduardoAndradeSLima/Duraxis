import type { StorageKeyManager } from "../../security/storage-key-manager.js";
import {
  normalizePhysicalStorage,
  type PublicStorageContext,
} from "../../physical/public-boundary.js";
import { parseRecordKey } from "../../catalog/collection-schema-model.js";

import type { StorageDriver } from "@duraxis/storage";
import type { CollectionDefinition } from "../../catalog/collection-schema-model.js";
import type { RecordDecodingContext } from "../../physical/contracts/physical-codec.js";
import type { ResourceScope } from "../../resources/resource-manager.js";
import type { Manifest } from "../../commit/metadata-models.js";
import type { PhysicalStorageContext } from "../../physical/contracts/physical-storage-context.js";
import { BPlusTree } from "../bptree/bptree.js";
import { BPlusTreeNodeStore } from "../bptree/bptree-node-store.js";
import type {
  BatchOperation,
  BPlusTreeNodeIO,
  ScanOptions,
  ScanMetrics,
} from "../bptree/bptree-node.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export class PrimaryIndex {
  private readonly keys: PhysicalStorageContext;
  public readonly tree: BPlusTree;

  constructor(storage: StorageDriver, keys: StorageKeyManager, nodes?: BPlusTreeNodeIO);
  /** @internal */
  constructor(storage: StorageDriver, keys: PublicStorageContext, nodes?: BPlusTreeNodeIO);
  public constructor(
    private readonly storage: StorageDriver,
    keys: PublicStorageContext,
    nodes: BPlusTreeNodeIO | undefined = undefined,
  ) {
    keys = normalizePhysicalStorage(keys);

    this.keys = keys;

    if (nodes === undefined) nodes = new BPlusTreeNodeStore(storage, keys);

    this.tree = new BPlusTree(
      nodes,
      {},
      keys.physical.indexes.forIndex?.("primary") ?? keys.physical.indexes,
    );
  }

  public async getReference(
    manifest: Manifest,
    logicalKey: string,
    metrics?: ScanMetrics,
  ): Promise<string | null> {
    this.keys.validateIndexEntryKey(logicalKey);

    const value = await this.tree.get(manifest.primaryRoot, encoder.encode(logicalKey), metrics);

    if (value == null) return null;

    const ref = this.keys.physical.references.decodeObjectReference(value);
    this.keys.physical.references.validateObjectKey(ref);

    return ref;
  }

  public async prepare(
    root: string | null,
    changes: ReadonlyMap<string, string | null>,
  ): Promise<string | null> {
    const operations: BatchOperation[] = [];

    for (const [logicalKey, physicalRef] of changes) {
      this.keys.validateIndexEntryKey(logicalKey);

      if (physicalRef == null) {
        operations.push({
          type: "delete",
          key: encoder.encode(logicalKey),
        });
      } else {
        this.keys.physical.references.validateObjectKey(physicalRef);

        operations.push({
          type: "put",
          key: encoder.encode(logicalKey),
          value: this.keys.physical.references.encodeObjectReference(physicalRef),
        });
      }
    }

    return this.tree.batch(root, operations);
  }

  public async readObject(
    ref: string,
    options?: {
      readonly maxBytes?: number;
      readonly document?: boolean;
      /** @internal */ readonly entity?: string;
      /** @internal */ readonly schema?: CollectionDefinition;
      /** @internal */ readonly maxDocumentBytes?: number;
      /** @internal */ readonly decoding?: RecordDecodingContext;
      /** @internal */ readonly resources?: ResourceScope;
    },
  ): Promise<Uint8Array> {
    this.keys.physical.references.validateObjectKey(ref);

    const { decoding, resources, ...storageOptions } = options ?? {},
      object = await this.storage.get(ref, storageOptions);

    if (object == null) throw new Error(`Missing committed object: ${ref}`);

    this.keys.physical.references.verifyObject(ref, object.data);

    const copyReservation = resources?.reserve({ workingBytes: object.data.byteLength });
    let data: Uint8Array;
    try {
      data = new Uint8Array(object.data);

      const context = {
        storage: this.storage,
        ...(resources ? { resources } : {}),
        entity: options?.entity,
        ...decoding,
        ...(options?.schema ? { schema: options.schema } : {}),
        authenticatedReference: ref,
        limits: {
          ...decoding?.limits,
          ...(options?.maxDocumentBytes === undefined
            ? {}
            : { logicalDocumentBytes: options.maxDocumentBytes }),
          ...(decoding?.limits?.persistedBytes !== undefined
            ? { persistedBytes: decoding.limits.persistedBytes }
            : options?.maxBytes === undefined
              ? {}
              : { persistedBytes: options.maxBytes }),
        },
      };

      if (options?.document)
        await this.keys.physical.records.verifyReference(ref, data, {
          ...context,
        });
      if (options?.document) await this.keys.physical.records.validateRecord(data, context);

      return data;
    } finally {
      copyReservation?.release();
    }
  }

  public async *referencesMany(
    manifest: Manifest,
    logicalKeys: readonly string[],
    options: { signal?: AbortSignal; metrics?: ScanMetrics } = {},
  ): AsyncIterable<{ key: string; ref: string }> {
    const ranges = logicalKeys.map((key) => {
      this.keys.validateIndexEntryKey(key);
      const encoded = encoder.encode(key);
      return { gte: encoded, lte: encoded };
    });

    for await (const entry of this.tree.scanMany(manifest.primaryRoot, ranges, options)) {
      const key = decoder.decode(entry.key),
        ref = this.keys.physical.references.decodeObjectReference(entry.value);

      this.keys.physical.references.validateObjectKey(ref);

      yield { key, ref };
    }
  }

  public async read(
    manifest: Manifest,
    logicalKey: string,
    metrics?: ScanMetrics,
  ): Promise<Uint8Array | null> {
    const ref = await this.getReference(manifest, logicalKey, metrics);

    return ref == null
      ? null
      : this.readObject(ref, {
          document: parseRecordKey(logicalKey) !== null,
          entity: parseRecordKey(logicalKey)?.collection,
        });
  }

  public async *scanReferences(
    root: string | null,
    options: ScanOptions = {},
  ): AsyncIterable<{ key: string; ref: string }> {
    for await (const entry of this.tree.scan(root, options)) {
      const key = decoder.decode(entry.key);
      const ref = this.keys.physical.references.decodeObjectReference(entry.value);

      this.keys.validateIndexEntryKey(key);
      this.keys.physical.references.validateObjectKey(ref);

      yield { key, ref };
    }
  }
}
