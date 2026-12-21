import { standaloneIndexes } from "../../physical/public-boundary.js";
import type { IndexStorageStrategy } from "../../physical/contracts/index-storage-strategy.js";
import type { StorageReadOptions } from "@duraxis/storage";
import {
  estimateBytes,
  ResourceScope,
  type ResourceReservation,
} from "../../resources/resource-manager.js";
import type { BPlusTreeNode, BPlusTreeNodeIO, NodeId } from "./bptree-node.js";

export class BPlusTreeNodeCache implements BPlusTreeNodeIO {
  /** @internal */
  public hasCached(ref: NodeId): boolean {
    return this.entries.has(ref) || (this.source.hasCached?.(ref) ?? false);
  }

  /** @internal */
  public readCost(node: BPlusTreeNode) {
    return this.source.readCost?.(node);
  }

  private readonly indexes: IndexStorageStrategy;
  private readonly entries = new Map<NodeId, BPlusTreeNode>();
  private readonly sizes = new Map<NodeId, number>();
  private readonly pageSizes = new Map<NodeId, number>();
  private readonly pending = new Map<NodeId, Promise<BPlusTreeNode>>();
  private bytes = 0;
  private readonly reservation: ResourceReservation;
  private hits = 0;
  private misses = 0;
  private disposed = false;

  constructor(
    source: BPlusTreeNodeIO,
    capacity?: number,
    maxBytes?: number,
    resources?: ResourceScope,
  );

  /** @internal */
  constructor(
    source: BPlusTreeNodeIO,
    capacity: number | undefined,
    maxBytes: number | undefined,
    resources: ResourceScope | undefined,
    indexes: IndexStorageStrategy,
  );

  public constructor(
    private readonly source: BPlusTreeNodeIO,
    private readonly capacity = 256,
    private readonly maxBytes = 4 * 1024 * 1024,
    public readonly resources = new ResourceScope({}),
    indexes?: IndexStorageStrategy,
  ) {
    if (arguments.length >= 5 && !indexes)
      throw new Error("Missing physical index storage context");

    this.indexes = indexes ?? standaloneIndexes();
    this.reservation = resources.reserve({});

    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
      throw new RangeError("Invalid cache byte limit");

    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 65_536)
      throw new Error("Invalid B+tree node cache capacity");
  }

  public async read(ref: NodeId, options: StorageReadOptions = {}): Promise<BPlusTreeNode> {
    options.signal?.throwIfAborted();

    const cached = this.entries.get(ref);

    if (cached) {
      if (options.maxBytes !== undefined && this.pageSizes.get(ref)! > options.maxBytes)
        throw new Error("Cached node exceeds read byte limit");

      this.hits++;
      this.entries.delete(ref);
      this.entries.set(ref, cached);
      return cached;
    }

    if (!options.signal) {
      const inflight = this.pending.get(ref);
      if (inflight) {
        const node = await inflight;

        if (options.maxBytes !== undefined && this.indexes.pages.measure(node) > options.maxBytes)
          throw new Error("Cached node exceeds read byte limit");

        return node;
      }
    }

    this.misses++;

    const load = this.source.read(ref, options);
    if (!options.signal && this.pending.size < this.capacity) this.pending.set(ref, load);

    let node: BPlusTreeNode;

    try {
      node = await load;
    } finally {
      if (this.pending.get(ref) === load) this.pending.delete(ref);
    }

    if (this.entries.has(ref)) return this.entries.get(ref)!;

    this.remember(ref, node);
    return node;
  }

  /** @internal */
  public stagedReference(policy: import("./bptree-node.js").BPlusTreeOptions): NodeId | undefined {
    return this.source.stagedReference?.(policy);
  }

  private remember(ref: NodeId, node: BPlusTreeNode): void {
    if (this.disposed) return;

    const size = estimateBytes(node),
      pageSize = this.indexes.pages.measure(node);

    if (size > this.maxBytes) return;

    while (this.entries.size >= this.capacity || this.bytes + size > this.maxBytes) {
      const oldest = this.entries.keys().next().value!;
      this.bytes -= this.sizes.get(oldest)!;
      this.sizes.delete(oldest);
      this.pageSizes.delete(oldest);
      this.entries.delete(oldest);
    }

    this.reservation.resize({ workingBytes: this.bytes + size });
    this.bytes += size;
    this.sizes.set(ref, size);
    this.pageSizes.set(ref, pageSize);
    this.entries.set(ref, node);
  }

  public async write(node: BPlusTreeNode): Promise<NodeId> {
    const immutable = structuredClone(node);
    const ref = await this.source.write(immutable);
    this.remember(ref, immutable);
    return ref;
  }
  /** @internal */
  public async writeWithPolicy(
    node: BPlusTreeNode,
    policy: import("./bptree-node.js").BPlusTreeOptions,
  ): Promise<NodeId> {
    const immutable = structuredClone(node);

    const ref = this.source.writeWithPolicy
      ? await this.source.writeWithPolicy(immutable, policy)
      : await this.source.write(immutable);

    this.remember(ref, immutable);

    return ref;
  }

  public clear(): void {
    this.entries.clear();
    this.sizes.clear();
    this.pageSizes.clear();
    this.pending.clear();
    this.bytes = 0;
    this.reservation.resize({});
  }

  public dispose(): void {
    this.disposed = true;
    this.entries.clear();
    this.sizes.clear();
    this.pageSizes.clear();
    this.pending.clear();
    this.bytes = 0;
    this.reservation.release();
  }

  public getMetrics(): { readonly hits: number; readonly misses: number; readonly bytes: number } {
    return { hits: this.hits, misses: this.misses, bytes: this.bytes };
  }
}
