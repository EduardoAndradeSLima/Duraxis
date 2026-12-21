import { standaloneIndexes } from "../../physical/public-boundary.js";
import type { IndexStorageStrategy } from "../../physical/contracts/index-storage-strategy.js";
import type { BPlusTreeNodeIO, EncodedKey, NodeId } from "./bptree-node.js";
import { compareKeys, equalKeys } from "./bptree-keys.js";
import {
  ResourceExhaustedError,
  estimateBytes,
  type ResourceScope,
} from "../../resources/resource-manager.js";
import {
  TraversalBudget,
  isTraversalInterruption,
  type TraversalOptions,
} from "../../resources/traversal-budget.js";

export interface BPlusTreeValidationResult {
  readonly valid: boolean;
  readonly height: number;
  readonly nodeCount: number;
  readonly leafCount: number;
  readonly entryCount: number;
  readonly errors: readonly string[];
}

interface Bounds {
  min: EncodedKey;
  max: EncodedKey;
  height: number;
}

export class BPlusTreeValidator {
  private readonly indexes: IndexStorageStrategy;
  private readonly maxKeys: number;
  private readonly maxNodeBytes: number;

  constructor(nodes: BPlusTreeNodeIO, maxKeys?: number, maxNodeBytes?: number);

  /** @internal */
  constructor(
    nodes: BPlusTreeNodeIO,
    maxKeys: number | undefined,
    maxNodeBytes: number | undefined,
    indexes: IndexStorageStrategy,
  );

  public constructor(
    private readonly nodes: BPlusTreeNodeIO,
    maxKeys: number | undefined = undefined,
    maxNodeBytes: number | undefined = undefined,
    indexes?: IndexStorageStrategy,
  ) {
    if (arguments.length >= 4 && !indexes)
      throw new Error("Missing physical index storage context");

    this.indexes = indexes ?? standaloneIndexes();

    const policy = this.indexes.resolvePagePolicy({
      maxKeys: maxKeys === null ? NaN : maxKeys,
      maxNodeBytes: maxNodeBytes === null ? NaN : maxNodeBytes,
    });

    this.maxKeys = policy.maxKeys;
    this.maxNodeBytes = policy.maxNodeBytes;
  }

  public async validate(
    root: NodeId | null,
    options: TraversalOptions = {},
    resources: ResourceScope | undefined = this.nodes.resources,
  ): Promise<BPlusTreeValidationResult> {
    if (this.indexes.forRoot)
      return new BPlusTreeValidator(
        this.nodes,
        undefined,
        undefined,
        this.indexes.forRoot(root),
      ).validate(root, options, resources);

    const budget = new TraversalBudget(undefined, options, resources);

    const errors: string[] = [];
    const seen = new Set<NodeId>();

    let nodeCount = 0,
      leafCount = 0,
      entryCount = 0;

    const error = (message: string) => {
      budget.check();

      if (errors.length >= budget.maxErrors)
        throw new ResourceExhaustedError("validationErrors", budget.maxErrors);

      budget.retain(message.length * 2 + 32);
      errors.push(message);
    };

    const visit = async (
      ref: NodeId,
      depth: number,
      lower: EncodedKey | null,
      upper: EncodedKey | null,
    ): Promise<Bounds | null> => {
      budget.check();

      if (seen.has(ref)) {
        error(`Cycle or duplicate node reference: ${ref}`);
        return null;
      }

      budget.reference(ref, depth);
      seen.add(ref);

      let node;

      try {
        node = await budget.readOperation(
          () =>
            this.nodes.read(ref, {
              signal: budget.signal,
              maxBytes: this.indexes.pages.maxBytes,
            }),
          this.indexes.pages.maxBytes * 3,
          false,
        );
      } catch (cause) {
        if (budget.signal.aborted || isTraversalInterruption(cause)) throw cause;
        error(`Unreadable node ${ref}: ${String(cause).slice(0, 1024)}`);
        return null;
      }

      nodeCount++;

      let size;

      try {
        size = this.indexes.pages.measure(node);
      } catch (cause) {
        error(`Invalid page ${ref}: ${String(cause).slice(0, 1024)}`);
        return null;
      }

      budget.consumeBytes(size);

      const retained = budget.resources.reserve({ workingBytes: estimateBytes(node) });

      try {
        if (size > this.maxNodeBytes) error(`Page size exceeded at ${ref}`);
        if (node.keys.length > this.maxKeys) error(`Too many keys at ${ref}`);

        if (!node.keys.length) {
          error(`Empty reachable node: ${ref}`);
          return null;
        }

        if (node.type == "leaf") {
          leafCount++;
          entryCount += node.keys.length;

          for (const key of node.keys)
            if (
              (lower != null && compareKeys(key, lower) < 0) ||
              (upper != null && compareKeys(key, upper) >= 0)
            )
              error(`Leaf key outside subtree bounds: ${ref}`);

          return { min: node.keys[0]!, max: node.keys[node.keys.length - 1]!, height: 1 };
        }

        let first: Bounds | null = null,
          previous: Bounds | null = null;

        let complete = true;

        for (let i = 0; i < node.children.length; i++) {
          const child = await visit(
            node.children[i]!,
            depth + 1,
            i == 0 ? lower : node.keys[i - 1]!,
            i == node.keys.length ? upper : node.keys[i]!,
          );

          if (!child) {
            complete = false;
            previous = null;
            continue;
          }

          if (!first) first = child;
          if (child.height != first.height) error(`Unequal leaf depth at ${ref}`);

          if (i > 0 && !equalKeys(child.min, node.keys[i - 1]!))
            error(`Incorrect separator at ${ref} index ${i - 1}`);

          if (previous && compareKeys(previous.max, child.min) >= 0)
            error(`Overlapping child key ranges at ${ref}`);

          previous = child;
        }

        return complete && first && previous
          ? { min: first.min, max: previous.max, height: first.height + 1 }
          : null;
      } finally {
        retained.release();
      }
    };

    try {
      budget.check();

      const bounds = root == null ? null : await visit(root, 0, null, null);

      return {
        valid: errors.length == 0 && (root == null || bounds != null),
        height: bounds?.height ?? 0,
        nodeCount,
        leafCount,
        entryCount,
        errors,
      };
    } finally {
      budget.close();
    }
  }

  public async reachableNodes(
    root: NodeId | null,
    options: TraversalOptions = {},
  ): Promise<ReadonlySet<NodeId>> {
    const budget = new TraversalBudget(undefined, options, this.nodes.resources);
    const found = new Set<NodeId>();

    const walk = async (ref: NodeId, depth: number): Promise<void> => {
      budget.check();

      if (found.has(ref)) throw new Error("B+tree cycle or duplicate node reference");

      budget.reference(ref, depth);
      found.add(ref);

      const node = await budget.readOperation(
        () =>
          this.nodes.read(ref, {
            signal: budget.signal,
            maxBytes: this.indexes.pages.maxBytes,
          }),
        this.indexes.pages.maxBytes * 3,
        false,
      );

      budget.consumeBytes(this.indexes.pages.measure(node));

      const retained = budget.resources.reserve({ workingBytes: estimateBytes(node) });

      try {
        if (node.type == "internal")
          for (const child of node.children) await walk(child, depth + 1);
      } finally {
        retained.release();
      }
    };

    try {
      budget.check();
      if (root != null) await walk(root, 0);
      return found;
    } finally {
      budget.close();
    }
  }
}
