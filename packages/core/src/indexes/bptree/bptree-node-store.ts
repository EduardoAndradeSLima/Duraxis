import type { StorageKeyManager } from "../../security/storage-key-manager.js";
import {
  normalizePhysicalStorage,
  type PublicStorageContext,
} from "../../physical/public-boundary.js";
import type { StorageDriver, StorageReadOptions } from "@duraxis/storage";

import { assertDigest } from "../../integrity/integrity.js";

import type { BPlusTreeNode, BPlusTreeNodeIO, NodeId } from "./bptree-node.js";

export class BPlusTreeNodeStore implements BPlusTreeNodeIO {
  private readonly readCosts = new WeakMap<BPlusTreeNode, { requests: number; bytes: number }>();
  /** @internal */
  public hasCached(ref: NodeId): boolean {
    return this.storage.hasCached?.(ref) ?? false;
  }

  /** @internal */
  public readCost(node: BPlusTreeNode) {
    return this.readCosts.get(node);
  }

  private readonly references;
  private readonly indexes;

  constructor(storage: StorageDriver, keys: StorageKeyManager);

  /** @internal */
  public constructor(storage: StorageDriver, keys: PublicStorageContext);

  public constructor(
    private readonly storage: StorageDriver,
    keys: PublicStorageContext,
  ) {
    keys = normalizePhysicalStorage(keys);

    this.indexes = keys.physical.indexes;
    this.references = keys.physical.references;
  }

  public get nodePrefix(): string {
    return this.references.nodePrefix;
  }

  /** @internal */
  public stagedReference(policy: import("./bptree-node.js").BPlusTreeOptions): NodeId | undefined {
    return this.indexes.forRoot
      ? this.references.nodeReference(new Uint8Array(), policy)
      : undefined;
  }

  public validateReference(ref: NodeId): void {
    this.references.validateNodeReference(ref);
  }

  public async read(ref: NodeId, options: StorageReadOptions = {}): Promise<BPlusTreeNode> {
    this.validateReference(ref);

    const stored = await this.storage.get(ref, {
      ...options,
      maxBytes: Math.min(
        this.indexes.pages.maxBytes,
        options.maxBytes ?? this.indexes.pages.maxBytes,
      ),
    });

    if (!stored) throw new Error(`Missing B+tree node: ${ref}`);

    assertDigest(stored.data, this.references.nodeDigest(ref));

    const node = this.indexes.pages.decode(stored.data);

    this.readCosts.set(node, {
      requests: stored.physicalRequests ?? 1,
      bytes: stored.physicalBytesRead ?? stored.data.length,
    });

    if (node.type == "internal") for (const child of node.children) this.validateReference(child);

    this.indexes.validateNodePolicy?.(ref, node);

    return node;
  }

  public async write(node: BPlusTreeNode): Promise<NodeId> {
    return this.writeWithPolicy(node, this.indexes.resolvePagePolicy());
  }

  /** @internal */
  public async writeWithPolicy(
    node: BPlusTreeNode,
    policy: import("./bptree-node.js").BPlusTreeOptions,
  ): Promise<NodeId> {
    if (
      this.indexes.forRoot &&
      (node.keys.length > (policy.maxKeys ?? 4096) ||
        this.indexes.pages.measure(node) > (policy.maxNodeBytes ?? this.indexes.pages.maxBytes))
    )
      throw new Error("Resolved physical references exceed page capacity");

    const bytes = this.indexes.pages.encode(node);

    if (node.type == "internal") for (const child of node.children) this.validateReference(child);

    const ref = this.references.nodeReference(bytes, policy);

    const result = await this.storage.put(ref, bytes, {
      condition: {
        type: "if-absent",
      },
    });

    if (!result.success) throw new Error("Unexpected B+tree node collision");

    return ref;
  }
}
