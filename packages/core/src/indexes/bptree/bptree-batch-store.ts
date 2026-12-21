import type { StorageReadOptions } from "@duraxis/storage";
import { randomUUID } from "node:crypto";

import type { BPlusTreeNode, BPlusTreeNodeIO, NodeId } from "./bptree-node.js";

import type { IndexStorageStrategy } from "../../physical/contracts/index-storage-strategy.js";
import { estimateBytes, type ResourceReservation } from "../../resources/resource-manager.js";
import { addBPlusTreeProfileCount as profile } from "./profile-counters.js";

export class BPlusTreeBatchStore implements BPlusTreeNodeIO {
  private readonly staged = new Map<NodeId, BPlusTreeNode>();
  private readonly policies = new Map<NodeId, import("./bptree-node.js").BPlusTreeOptions>();

  private readonly prefix = `@duraxis-staged:${randomUUID()}:`;
  private readonly reservation?: ResourceReservation;
  private bytes = 0;

  public constructor(
    private readonly backing: BPlusTreeNodeIO,
    private readonly indexes: IndexStorageStrategy,
  ) {
    if (!indexes) throw new Error("Missing physical index storage context");
    this.reservation = backing.resources?.reserve({});
  }

  public dispose(): void {
    this.staged.clear();
    this.policies.clear();
    this.bytes = 0;
    this.reservation?.release();
  }

  public async read(ref: NodeId, options: StorageReadOptions = {}): Promise<BPlusTreeNode> {
    options.signal?.throwIfAborted();

    if (this.staged.has(ref) || ref.startsWith("@duraxis-staged:")) {
      const node = this.staged.get(ref);
      if (!node) throw new Error("Unknown or foreign staged B+tree node");
      return node;
    }

    return this.backing.read(ref, options);
  }

  public async write(node: BPlusTreeNode): Promise<NodeId> {
    return this.stage(node);
  }

  private stage(node: BPlusTreeNode, policy?: import("./bptree-node.js").BPlusTreeOptions): NodeId {
    const clone = this.indexes.pages.cloneForStaging(node);

    const id =
      (policy && this.backing.stagedReference?.(policy)) ?? `${this.prefix}${randomUUID()}`;

    const size = estimateBytes(clone) + id.length * 2 + 128;

    this.reservation?.resize({ workingBytes: this.bytes + size });
    this.staged.set(id, clone);
    this.bytes += size;
    profile("stagedNodes");

    return id;
  }

  public async flush(root: NodeId | null): Promise<NodeId | null> {
    if (root == null) return null;

    const memo = new Map<NodeId, NodeId>();
    const visiting = new Set<NodeId>();

    const resolve = async (id: NodeId): Promise<NodeId> => {
      if (!this.staged.has(id) && !id.startsWith("@duraxis-staged:")) return id;

      const cached = memo.get(id);

      if (cached) return cached;

      if (visiting.has(id)) throw new Error("B+tree staged reference cycle");

      const node = this.staged.get(id);

      if (!node) throw new Error("Unknown or foreign staged B+tree node");

      visiting.add(id);

      try {
        const children: NodeId[] = [];

        if (node.type == "internal")
          for (const child of node.children) children.push(await resolve(child));

        const persisted: BPlusTreeNode =
          node.type == "leaf"
            ? node
            : {
                type: "internal",
                keys: [...node.keys],
                children,
              };

        const policy = this.policies.get(id);

        const physical =
          policy && this.backing.writeWithPolicy
            ? await this.backing.writeWithPolicy(persisted, policy)
            : await this.backing.write(persisted);

        memo.set(id, physical);

        return physical;
      } finally {
        visiting.delete(id);
      }
    };

    const physicalRoot = await resolve(root);
    profile("persistedStagedNodes", memo.size);
    profile("discardedStagedNodes", Math.max(0, this.staged.size - memo.size));

    return physicalRoot;
  }

  /** @internal */
  public async writeWithPolicy(
    node: BPlusTreeNode,
    policy: import("./bptree-node.js").BPlusTreeOptions,
  ): Promise<NodeId> {
    const ref = this.stage(node, policy);

    this.policies.set(ref, policy);

    return ref;
  }
}
