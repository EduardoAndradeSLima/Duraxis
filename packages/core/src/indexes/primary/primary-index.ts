import { parseRecordKey } from "../../catalog/collection-schema.js";
import { isSegmentedRecord } from "../../catalog/segmented-record.js";
import type { StorageDriver } from "@duraxis/storage";
import type { Manifest } from "../../commit/manifest.js";
import { StorageKeyManager } from "../../security/storage-key-manager.js";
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
  public readonly tree: BPlusTree;

  public constructor(
    private readonly storage: StorageDriver,
    private readonly keys: StorageKeyManager,
    nodes: BPlusTreeNodeIO = new BPlusTreeNodeStore(storage, keys),
  ) {
    this.tree = new BPlusTree(nodes);
  }

  public async getReference(
    manifest: Manifest,
    logicalKey: string,
    metrics?: ScanMetrics,
  ): Promise<string | null> {
    this.keys.validateIndexEntryKey(logicalKey);

    const value = await this.tree.get(manifest.primaryRoot, encoder.encode(logicalKey), metrics);

    if (value == null) return null;

    const ref = decoder.decode(value);
    this.keys.validateObjectKey(ref);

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
        this.keys.validateObjectKey(physicalRef);

        operations.push({
          type: "put",
          key: encoder.encode(logicalKey),
          value: encoder.encode(physicalRef),
        });
      }
    }

    return this.tree.batch(root, operations);
  }

  public async readObject(
    ref: string,
    options?: { readonly maxBytes?: number; readonly document?: boolean },
  ): Promise<Uint8Array> {
    this.keys.validateObjectKey(ref);

    const object = await this.storage.get(ref, options);

    if (object == null) throw new Error(`Missing committed object: ${ref}`);

    this.keys.verifyObject(ref, object.data);

    if (
      options?.document &&
      Boolean(this.keys.segmentedReference(ref)) !== isSegmentedRecord(object.data)
    )
      throw new Error("Document encoding does not match immutable reference");

    return new Uint8Array(object.data);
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
        ref = decoder.decode(entry.value);
      this.keys.validateObjectKey(ref);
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
      : this.readObject(ref, { document: parseRecordKey(logicalKey) !== null });
  }

  public async *scanReferences(
    root: string | null,
    options: ScanOptions = {},
  ): AsyncIterable<{ key: string; ref: string }> {
    for await (const entry of this.tree.scan(root, options)) {
      const key = decoder.decode(entry.key);
      const ref = decoder.decode(entry.value);

      this.keys.validateIndexEntryKey(key);
      this.keys.validateObjectKey(ref);

      yield { key, ref };
    }
  }
}
