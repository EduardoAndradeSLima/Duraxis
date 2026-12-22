import { standaloneIndexes } from "../../physical/public-boundary.js";
import type { IndexStorageStrategy } from "../../physical/contracts/index-storage-strategy.js";
import type {
  BatchOperation,
  BPlusTreeNode,
  BPlusTreeNodeIO,
  EncodedKey,
  EncodedValue,
  IndexEntry,
  InternalNode,
  LeafNode,
  NodeId,
  ScanOptions,
  ScanMetrics,
} from "./bptree-node.js";
import { BPlusTreeCapacityError } from "./bptree-node.js";
import { ResourceExhaustedError } from "../../resources/resource-manager.js";

import {
  decodeIndexKey,
  decodeIndexValue,
  encodeIndexKey,
  encodeIndexValue,
  compareKeys,
  equalKeys,
  equalValues,
  lowerBound,
  upperBound,
} from "./bptree-keys.js";

import { BPlusTreeBatchStore } from "./bptree-batch-store.js";

import type { BPlusTreeOptions } from "./bptree-node.js";
interface Change {
  readonly ref: NodeId;
  readonly changed: boolean;
  readonly split?: {
    separator: EncodedKey;
    right: NodeId;
  };
}

const MAX_DEPTH = 128;

interface TraversalVisited extends Set<NodeId> {
  readonly exclusiveLower: boolean;
  readonly exclusiveUpper: boolean;
}

function encodedByteLength(value: EncodedKey | EncodedValue): number {
  const encoded = value as unknown;
  return typeof encoded === "string" ? Buffer.byteLength(encoded) : (encoded as Uint8Array).length;
}

export class BPlusTree {
  private readonly indexes: IndexStorageStrategy;
  private readonly maxKeys: number;
  private readonly maxNodeBytes: number;
  private readonly pagePolicy;

  private encodeKey(key: Uint8Array): EncodedKey {
    return this.indexes.pages.keyRepresentation.kind === "encoded"
      ? (this.indexes.pages.keyRepresentation.encode(key) as unknown as EncodedKey)
      : encodeIndexKey(key);
  }

  private decodeKey(key: EncodedKey): Uint8Array {
    return this.indexes.pages.keyRepresentation.kind === "encoded"
      ? this.indexes.pages.keyRepresentation.decode(key)
      : decodeIndexKey(key);
  }

  private encodeValue(value: Uint8Array): EncodedValue {
    return this.indexes.pages.valueRepresentation.kind === "encoded"
      ? (this.indexes.pages.valueRepresentation.encode(value) as unknown as EncodedValue)
      : encodeIndexValue(value);
  }

  private decodeValue(value: EncodedValue): Uint8Array {
    return this.indexes.pages.valueRepresentation.kind === "encoded"
      ? this.indexes.pages.valueRepresentation.decode(value)
      : decodeIndexValue(value);
  }

  constructor(nodes: BPlusTreeNodeIO, options?: BPlusTreeOptions);

  /** @internal */
  constructor(
    nodes: BPlusTreeNodeIO,
    options: BPlusTreeOptions | undefined,
    indexes: IndexStorageStrategy,
  );

  public constructor(
    private readonly nodes: BPlusTreeNodeIO,
    options: BPlusTreeOptions = {},
    indexes?: IndexStorageStrategy,
  ) {
    if (arguments.length >= 3 && !indexes)
      throw new Error("Missing physical index storage context");

    this.indexes = indexes ?? standaloneIndexes();

    const policy = this.indexes.resolvePagePolicy(options);

    this.maxKeys = policy.maxKeys;
    this.maxNodeBytes = policy.maxNodeBytes;
    this.pagePolicy = policy;
  }

  private async readNode(
    ref: NodeId,
    options?: import("@duraxis/storage").StorageReadOptions,
  ): Promise<BPlusTreeNode> {
    const cached = this.indexes.observe ? this.nodes.hasCached?.(ref) === true : false;

    const node = await this.nodes.read(ref, options);

    if (this.indexes.observe) {
      const cost = this.nodes.readCost?.(node);

      this.indexes.observe({
        cacheHit: cached,
        pageReads: cached ? 0 : (cost?.requests ?? 1),
        readBytes: cached ? 0 : (cost?.bytes ?? 0),
      });
    }

    return node;
  }

  public async get(
    root: NodeId | null,
    key: Uint8Array,
    metrics?: ScanMetrics,
  ): Promise<Uint8Array | null> {
    this.indexes.observe?.({ pointReads: 1 });
    const target = this.encodeKey(key);

    if (root == null) return null;

    let cursor = root;
    const seen = new Set<NodeId>();

    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      if (seen.has(cursor)) throw new Error("B+tree reference cycle detected");

      seen.add(cursor);

      const node = await this.readNode(cursor);
      if (metrics) metrics.nodesVisited++;

      if (node.type == "leaf") {
        const position = lowerBound(node.keys, target);
        return node.keys[position] !== undefined && equalKeys(node.keys[position]!, target)
          ? this.decodeValue(node.values[position]!)
          : null;
      }

      cursor = node.children[upperBound(node.keys, target)]!;
    }

    throw new Error("B+tree maximum depth exceeded");
  }

  public async sampleLeaf(
    root: NodeId | null,
    lower: Uint8Array,
    upper: Uint8Array | undefined,
    random: () => number,
    options: Pick<ScanOptions, "signal" | "metrics"> = {},
  ): Promise<{ entries: readonly IndexEntry[]; probability: number }> {
    if (!root) return { entries: [], probability: 1 };

    const lo = this.encodeKey(lower),
      hi = upper && this.encodeKey(upper);

    let cursor = root,
      probability = 1;

    const seen = new Set<string>();

    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      options.signal?.throwIfAborted();

      if (seen.has(cursor)) throw new Error("B+tree sample reference cycle");

      seen.add(cursor);

      const node = await this.readNode(cursor, { signal: options.signal });

      if (options.metrics) options.metrics.nodesVisited++;

      if (node.type === "leaf") {
        const entries = node.keys.flatMap((key, i) =>
          compareKeys(key, lo) >= 0 && (!hi || compareKeys(key, hi) < 0)
            ? [{ key: this.decodeKey(key), value: this.decodeValue(node.values[i]!) }]
            : [],
        );

        if (options.metrics) options.metrics.entriesExamined += node.keys.length;

        return { entries, probability };
      }

      const first = upperBound(node.keys, lo),
        last = hi ? lowerBound(node.keys, hi) : node.children.length - 1;

      const count = last - first + 1;

      if (count < 1) return { entries: [], probability: 1 };

      const draw = random();

      if (!Number.isFinite(draw) || draw < 0 || draw >= 1)
        throw new Error("Invalid sample random draw");

      probability /= count;
      cursor = node.children[first + Math.floor(draw * count)]!;
    }

    throw new Error("B+tree sample maximum depth exceeded");
  }

  public async *scanMany(
    root: NodeId | null,
    ranges: readonly Pick<ScanOptions, "gte" | "lt" | "lte">[],
    options: Pick<ScanOptions, "signal" | "metrics"> = {},
  ): AsyncIterable<IndexEntry> {
    if (ranges.length > 4096) throw new Error("B+tree lookup batch limit exceeded");
    const encoded = ranges.map((range) => {
      if (!range.gte || (!range.lt && !range.lte))
        throw new Error("Multi-lookup requires bounded ranges");
      return {
        lower: this.encodeKey(range.gte),
        upper: this.encodeKey((range.lt ?? range.lte)!),
        inclusive: range.lt === undefined,
      };
    });
    const tree = this;
    async function* visit(
      ref: NodeId,
      active: typeof encoded,
      depth: number,
      ancestors: Set<NodeId>,
    ): AsyncIterable<IndexEntry> {
      options.signal?.throwIfAborted();
      tree.enter(ref, depth, ancestors);
      try {
        const node = await tree.nodes.read(ref);
        if (options.metrics) options.metrics.nodesVisited++;
        if (node.type === "leaf") {
          for (let i = 0; i < node.keys.length; i++) {
            const key = node.keys[i]!;
            if (
              !active.some(
                (range) =>
                  compareKeys(key, range.lower) >= 0 &&
                  (range.inclusive
                    ? compareKeys(key, range.upper) <= 0
                    : compareKeys(key, range.upper) < 0),
              )
            )
              continue;
            options.signal?.throwIfAborted();
            if (options.metrics) options.metrics.entriesExamined++;
            yield { key: tree.decodeKey(key), value: tree.decodeValue(node.values[i]!) };
          }
        } else {
          for (let i = 0; i < node.children.length; i++) {
            const low = i ? node.keys[i - 1] : undefined,
              high = node.keys[i];
            const selected = active.filter(
              (range) =>
                (high === undefined || compareKeys(range.lower, high) < 0) &&
                (low === undefined ||
                  (range.inclusive
                    ? compareKeys(range.upper, low) >= 0
                    : compareKeys(range.upper, low) > 0)),
            );
            if (selected.length) yield* visit(node.children[i]!, selected, depth + 1, ancestors);
          }
        }
      } finally {
        ancestors.delete(ref);
      }
    }
    if (root && encoded.length) yield* visit(root, encoded, 0, new Set());
  }

  public async put(root: NodeId | null, key: Uint8Array, value: Uint8Array): Promise<NodeId> {
    const result = await this.batch(root, [
      {
        type: "put",
        key,
        value,
      },
    ]);

    if (!result) throw new Error("Unexpected empty B+tree after put");

    return result;
  }

  public async delete(root: NodeId | null, key: Uint8Array): Promise<NodeId | null> {
    return this.batch(root, [
      {
        type: "delete",
        key,
      },
    ]);
  }

  public async batch(
    root: NodeId | null,
    operations: readonly BatchOperation[],
  ): Promise<NodeId | null> {
    const sampled = operations.slice(0, 64).filter((op) => op.type === "put");

    const average = sampled.length
      ? sampled.reduce(
          (sum, op) => sum + op.key.length + (op.type === "put" ? op.value.length : 0),
          0,
        ) / sampled.length
      : undefined;

    this.indexes.observe?.({
      writes: operations.length,
      entryBytes: average,
      keyBytes: sampled.length
        ? sampled.reduce((sum, op) => sum + op.key.length, 0) / sampled.length
        : undefined,
      valueBytes: sampled.length
        ? sampled.reduce((sum, op) => sum + (op.type === "put" ? op.value.length : 0), 0) /
          sampled.length
        : undefined,
    });

    const indexes = this.indexes.forRoot?.(root, average) ?? this.indexes;
    const policy = this.indexes.forRoot ? indexes.resolvePagePolicy() : this.pagePolicy;

    const stage = new BPlusTreeBatchStore(this.nodes, indexes);

    const working = new BPlusTree(
      stage,
      {
        maxKeys: policy.maxKeys,
        maxNodeBytes: policy.maxNodeBytes,
      },
      indexes,
    );

    try {
      let next = root;
      for (const op of operations) {
        if (op.type == "put") {
          const key = working.encodeKey(op.key);
          const value = working.encodeValue(op.value);
          next = await working.insertRoot(next, key, value);
        } else next = await working.removeRoot(next, working.encodeKey(op.key));
      }
      return await stage.flush(next);
    } finally {
      stage.dispose();
    }
  }

  public async *scan(root: NodeId | null, options: ScanOptions = {}): AsyncIterable<IndexEntry> {
    if (options.gt != undefined && options.gte != undefined)
      throw new Error("Use either gt or gte");

    if (options.lt != undefined && options.lte != undefined)
      throw new Error("Use either lt or lte");

    const lower =
      options.gt != undefined
        ? this.encodeKey(options.gt)
        : options.gte != undefined
          ? this.encodeKey(options.gte)
          : null;

    const upper =
      options.lt != undefined
        ? this.encodeKey(options.lt)
        : options.lte != undefined
          ? this.encodeKey(options.lte)
          : null;

    const limit = options.limit ?? Number.MAX_SAFE_INTEGER;

    if (!Number.isSafeInteger(limit) || limit < 0) throw new Error("Invalid scan limit");
    if (
      options.maxNodes !== undefined &&
      (!Number.isSafeInteger(options.maxNodes) || options.maxNodes < 1)
    )
      throw new Error("Invalid scan node budget");

    if (options.direction != null && options.direction != "ASC" && options.direction != "DESC")
      throw new Error("Invalid scan direction");
    if (lower != null && upper != null && compareKeys(lower, upper) > 0)
      throw new Error("Invalid scan range");
    if (root == null || limit == 0) return;
    const direction = options.direction ?? "ASC";
    const signal = options.signal;
    if (signal?.aborted) throw signal.reason ?? new Error("Scan cancelled");

    let count = 0;
    const visited = new Set<NodeId>() as TraversalVisited;
    Object.defineProperties(visited, {
      exclusiveLower: { value: options.gt !== undefined },
      exclusiveUpper: { value: options.lt !== undefined },
    });

    for await (const entry of this.traverse(
      root,
      lower,
      upper,
      direction,
      signal,
      options.metrics,
      0,
      visited,
      options.maxNodes ?? Number.MAX_SAFE_INTEGER,
    )) {
      if (signal?.aborted) throw signal.reason ?? new Error("Scan cancelled");
      options.metrics && options.metrics.entriesExamined++;
      this.indexes.observe?.({ rangeRows: 1 });
      yield entry;
      if (++count >= limit) return;
    }
  }

  private fits(node: BPlusTreeNode): boolean {
    if (node.keys.length > this.maxKeys) return false;

    try {
      const size = this.indexes.pages.measure(node);

      const target =
        node.type === "leaf" ? this.pagePolicy.leafBytes : this.pagePolicy.internalBytes;

      return size <= this.maxNodeBytes && (!target || size <= target || node.keys.length <= 1);
    } catch (error) {
      if (error instanceof BPlusTreeCapacityError) return false;
      throw error;
    }
  }

  private leafSplitCuts(keys: readonly EncodedKey[], values: readonly EncodedValue[]): number[] {
    const prefix = [0];
    for (let i = 0; i < keys.length; i++)
      prefix.push(prefix[i]! + encodedByteLength(keys[i]!) + encodedByteLength(values[i]!));
    const total = prefix.at(-1)!;

    return Array.from({ length: keys.length - 1 }, (_, i) => i + 1).sort(
      (a, b) => Math.abs(prefix[a]! * 2 - total) - Math.abs(prefix[b]! * 2 - total),
    );
  }

  private internalSplitCuts(keys: readonly EncodedKey[], children: readonly NodeId[]): number[] {
    const keyPrefix = [0],
      childPrefix = [0];
    for (const key of keys) keyPrefix.push(keyPrefix.at(-1)! + encodedByteLength(key));
    for (const child of children) childPrefix.push(childPrefix.at(-1)! + Buffer.byteLength(child));
    const keyTotal = keyPrefix.at(-1)!,
      childTotal = childPrefix.at(-1)!;

    return Array.from({ length: Math.max(0, keys.length - 2) }, (_, i) => i + 1).sort((a, b) => {
      const leftA = keyPrefix[a]! + childPrefix[a + 1]!,
        rightA = keyTotal - keyPrefix[a + 1]! + childTotal - childPrefix[a + 1]!,
        leftB = keyPrefix[b]! + childPrefix[b + 1]!,
        rightB = keyTotal - keyPrefix[b + 1]! + childTotal - childPrefix[b + 1]!;
      return Math.abs(leftA - rightA) - Math.abs(leftB - rightB);
    });
  }

  private async persist(node: BPlusTreeNode, knownToFit = false): Promise<NodeId> {
    if (!knownToFit && !this.fits(node))
      throw new Error("B+tree node exceeds configured page capacity");

    return this.nodes.writeWithPolicy
      ? this.nodes.writeWithPolicy(node, this.pagePolicy)
      : this.nodes.write(node);
  }

  private async insertRoot(
    root: NodeId | null,
    key: EncodedKey,
    value: EncodedValue,
  ): Promise<NodeId> {
    if (root == null)
      return this.persist({
        type: "leaf",
        keys: [key],
        values: [value],
      });

    const result = await this.insert(root, key, value, 0, new Set());

    if (!result.split) return result.ref;

    return this.persist({
      type: "internal",
      keys: [result.split.separator],
      children: [result.ref, result.split.right],
    });
  }

  private async insert(
    ref: NodeId,
    key: EncodedKey,
    value: EncodedValue,
    depth: number,
    ancestors: Set<NodeId>,
  ): Promise<Change> {
    this.enter(ref, depth, ancestors);

    try {
      const node = await this.readNode(ref);

      if (node.type == "leaf") {
        const keys = [...node.keys];
        const values = [...node.values];

        const pos = lowerBound(keys, key);

        if (keys[pos] !== undefined && equalKeys(keys[pos]!, key)) {
          if (equalValues(values[pos]!, value))
            return {
              ref,
              changed: false,
            };

          values[pos] = value;
        } else {
          keys.splice(pos, 0, key);
          values.splice(pos, 0, value);
        }

        const updated: LeafNode = {
          type: "leaf",
          keys,
          values,
        };

        if (this.fits(updated))
          return {
            ref: await this.persist(updated, true),
            changed: true,
          };

        const cuts = this.leafSplitCuts(keys, values);

        for (const cut of cuts) {
          const left: LeafNode = {
            type: "leaf",
            keys: keys.slice(0, cut),
            values: values.slice(0, cut),
          };

          const right: LeafNode = {
            type: "leaf",
            keys: keys.slice(cut),
            values: values.slice(cut),
          };

          if (!this.fits(left) || !this.fits(right)) continue;

          return {
            changed: true,
            ref: await this.persist(left, true),
            split: {
              separator: right.keys[0]!,
              right: await this.persist(right, true),
            },
          };
        }

        throw new Error("Cannot split B+tree leaf within page capacity");
      }

      const index = upperBound(node.keys, key);
      const modified = await this.insert(node.children[index]!, key, value, depth + 1, ancestors);

      if (!modified.changed)
        return {
          ref,
          changed: false,
        };

      const keys = [...node.keys];
      const children = [...node.children];

      children[index] = modified.ref;

      if (modified.split) {
        keys.splice(index, 0, modified.split.separator);
        children.splice(index + 1, 0, modified.split.right);
      }

      const updated: InternalNode = {
        type: "internal",
        keys,
        children,
      };

      if (this.fits(updated))
        return {
          ref: await this.persist(updated, true),
          changed: true,
        };

      const cuts = this.internalSplitCuts(keys, children);

      for (const cut of cuts) {
        const left: InternalNode = {
          type: "internal",
          keys: keys.slice(0, cut),
          children: children.slice(0, cut + 1),
        };

        const right: InternalNode = {
          type: "internal",
          keys: keys.slice(cut + 1),
          children: children.slice(cut + 1),
        };

        if (!this.fits(left) || !this.fits(right)) continue;

        return {
          changed: true,
          ref: await this.persist(left, true),
          split: {
            separator: keys[cut]!,
            right: await this.persist(right, true),
          },
        };
      }

      throw new Error("Cannot split B+tree internal node within page capacity");
    } finally {
      ancestors.delete(ref);
    }
  }

  private async removeRoot(root: NodeId | null, key: EncodedKey): Promise<NodeId | null> {
    if (root == null) return null;

    const changed = await this.remove(root, key, 0, new Set());

    if (!changed.changed) return root;

    let ref = changed.ref;

    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      const node = await this.readNode(ref);

      if (node.type == "leaf") return node.keys.length ? ref : null;

      if (node.keys.length != 0) return ref;

      ref = node.children[0]!;
    }

    throw new Error("B+tree maximum depth exceeded");
  }

  private async remove(
    ref: NodeId,
    key: EncodedKey,
    depth: number,
    ancestors: Set<NodeId>,
  ): Promise<Change> {
    this.enter(ref, depth, ancestors);

    try {
      const node = await this.readNode(ref);

      if (node.type == "leaf") {
        const index = lowerBound(node.keys, key);

        if (node.keys[index] === undefined || !equalKeys(node.keys[index]!, key))
          return {
            ref,
            changed: false,
          };

        const keys = [...node.keys];
        const values = [...node.values];

        keys.splice(index, 1);
        values.splice(index, 1);

        return {
          ref: await this.persist({
            type: "leaf",
            keys,
            values,
          }),
          changed: true,
        };
      }

      const index = upperBound(node.keys, key);
      const changed = await this.remove(node.children[index]!, key, depth + 1, ancestors);

      if (!changed.changed)
        return {
          ref,
          changed: false,
        };

      const children = [...node.children];

      children[index] = changed.ref;

      const child = await this.readNode(changed.ref);

      if (child.keys.length == 0 && children.length > 1) await this.rebalance(children, index);

      const rebuilt = await this.buildInternal(children);

      return {
        ref: await this.persist(rebuilt),
        changed: true,
      };
    } finally {
      ancestors.delete(ref);
    }
  }

  private async rebalance(children: NodeId[], index: number): Promise<void> {
    const leftIndex = index > 0 ? index - 1 : 0;

    const left = await this.readNode(children[leftIndex]!);
    const right = await this.readNode(children[leftIndex + 1]!);

    if (left.type != right.type) throw new Error("B+tree sibling type mismatch");

    if (left.type == "leaf" && right.type == "leaf") {
      const keys = [...left.keys, ...right.keys];
      const values = [...left.values, ...right.values];

      const merged: LeafNode = {
        type: "leaf",
        keys,
        values,
      };

      if (this.fits(merged)) {
        children.splice(leftIndex, 2, await this.persist(merged));
        return;
      }

      for (let cut = 1; cut < keys.length; cut++) {
        const a: LeafNode = {
          type: "leaf",
          keys: keys.slice(0, cut),
          values: values.slice(0, cut),
        };

        const b: LeafNode = {
          type: "leaf",
          keys: keys.slice(cut),
          values: values.slice(cut),
        };

        if (!this.fits(a) || !this.fits(b)) continue;

        children.splice(leftIndex, 2, await this.persist(a), await this.persist(b));

        return;
      }

      throw new Error("Cannot rebalance B+tree leaf within page capacity");
    }

    if (left.type == "internal" && right.type == "internal") {
      const refs = [...left.children, ...right.children];
      const merged = await this.buildInternal(refs);

      if (this.fits(merged)) {
        children.splice(leftIndex, 2, await this.persist(merged));
        return;
      }

      for (let cut = 2; cut <= refs.length - 2; cut++) {
        const a = await this.buildInternal(refs.slice(0, cut));
        const b = await this.buildInternal(refs.slice(cut));

        if (!this.fits(a) || !this.fits(b)) continue;

        children.splice(leftIndex, 2, await this.persist(a), await this.persist(b));
        return;
      }

      throw new Error("Cannot rebalance B+tree internal node within page capacity");
    }

    throw new Error("B+tree sibling type mismatch");
  }

  private async buildInternal(children: readonly NodeId[]): Promise<InternalNode> {
    if (children.length == 0) throw new Error("B+tree internal node cannot be childless");

    const keys: EncodedKey[] = [];

    for (let i = 1; i < children.length; i++) keys.push(await this.minimum(children[i]!));

    return {
      type: "internal",
      keys,
      children: [...children],
    };
  }

  private async minimum(ref: NodeId): Promise<EncodedKey> {
    const seen = new Set<NodeId>();
    let cursor = ref;

    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      if (seen.has(cursor)) throw new Error("B+tree reference cycle detected");

      seen.add(cursor);

      const node = await this.readNode(cursor);

      if (node.type == "leaf") {
        if (!node.keys.length) throw new Error("Empty B+tree subtree");

        return node.keys[0]!;
      }

      cursor = node.children[0]!;
    }

    throw new Error("B+tree maximum depth exceeded");
  }

  private enter(ref: NodeId, depth: number, ancestors: Set<NodeId>): void {
    if (depth >= MAX_DEPTH) throw new Error("B+tree maximum depth exceeded");
    if (ancestors.has(ref)) throw new Error("B+tree reference cycle detected");

    ancestors.add(ref);
  }

  private async *traverse(
    ref: NodeId,
    lower: EncodedKey | null,
    upper: EncodedKey | null,
    direction: "ASC" | "DESC",
    signal: AbortSignal | undefined,
    metrics: ScanOptions["metrics"],
    depth: number,
    seen: TraversalVisited,
    maxNodes: number,
  ): AsyncIterable<IndexEntry> {
    const { exclusiveLower, exclusiveUpper } = seen;
    if (signal?.aborted) throw signal.reason ?? new Error("Scan cancelled");
    if (depth >= MAX_DEPTH) throw new Error("B+tree maximum depth exceeded");
    if (seen.has(ref)) throw new Error("B+tree repeated reference or cycle detected");

    seen.add(ref);
    if (seen.size > maxNodes) throw new ResourceExhaustedError("scanNodes", maxNodes);

    const node = await this.readNode(ref);

    metrics && metrics.nodesVisited++;

    if (node.type == "leaf") {
      if (direction == "ASC") {
        let start = lower == null ? 0 : lowerBound(node.keys, lower);
        if (
          exclusiveLower &&
          lower !== null &&
          node.keys[start] &&
          equalKeys(node.keys[start]!, lower)
        )
          start++;

        for (let i = start; i < node.keys.length; i++) {
          const key = node.keys[i]!;

          if (
            upper != null &&
            (compareKeys(key, upper) > 0 || (exclusiveUpper && equalKeys(key, upper)))
          )
            return;

          yield {
            key: this.decodeKey(key),
            value: this.decodeValue(node.values[i]!),
          };
        }
        return;
      }
      let start = upper == null ? node.keys.length - 1 : upperBound(node.keys, upper) - 1;
      if (
        exclusiveUpper &&
        upper !== null &&
        node.keys[start] &&
        equalKeys(node.keys[start]!, upper)
      )
        start--;
      for (let i = start; i >= 0; i--) {
        const key = node.keys[i]!;
        if (
          lower != null &&
          (compareKeys(key, lower) < 0 || (exclusiveLower && equalKeys(key, lower)))
        )
          return;
        yield { key: this.decodeKey(key), value: this.decodeValue(node.values[i]!) };
      }
      return;
    }

    if (direction == "ASC") {
      const start = lower == null ? 0 : upperBound(node.keys, lower);

      for (let i = start; i < node.children.length; i++) {
        if (upper != null && i > 0 && compareKeys(node.keys[i - 1]!, upper) > 0) return;

        yield* this.traverse(
          node.children[i]!,
          lower,
          upper,
          direction,
          signal,
          metrics,
          depth + 1,
          seen,
          maxNodes,
        );
      }
      return;
    }
    const start = upper == null ? node.children.length - 1 : upperBound(node.keys, upper);
    for (let i = start; i >= 0; i--) {
      if (lower != null && i < node.keys.length && compareKeys(node.keys[i]!, lower) < 0) return;
      yield* this.traverse(
        node.children[i]!,
        lower,
        upper,
        direction,
        signal,
        metrics,
        depth + 1,
        seen,
        maxNodes,
      );
    }
  }
}
