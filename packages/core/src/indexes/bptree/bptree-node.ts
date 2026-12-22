import type { StorageReadOptions } from "@duraxis/storage";
import type { ResourceScope } from "../../resources/resource-manager.js";

export type NodeId = string;
export type EncodedKey = string;
export type EncodedValue = string;

export interface LeafNode {
  readonly type: "leaf";
  readonly keys: readonly EncodedKey[];
  readonly values: readonly EncodedValue[];
}

export interface InternalNode {
  readonly type: "internal";
  readonly keys: readonly EncodedKey[];
  readonly children: readonly NodeId[];
}

export type BPlusTreeNode = LeafNode | InternalNode;

export class BPlusTreeCapacityError extends Error {
  public constructor(message = "B+tree page exceeds codec capacity") {
    super(message);
    this.name = "BPlusTreeCapacityError";
  }
}

export interface IndexEntry {
  readonly key: Uint8Array;
  readonly value: Uint8Array;
}

export interface ScanOptions {
  readonly gt?: Uint8Array;
  readonly gte?: Uint8Array;
  readonly lt?: Uint8Array;
  readonly lte?: Uint8Array;
  readonly limit?: number;
  /** @internal Maximum distinct pages inspected by a scan. */
  readonly maxNodes?: number;
  readonly direction?: "ASC" | "DESC";
  readonly signal?: AbortSignal;
  readonly metrics?: ScanMetrics;
}

export interface ScanMetrics {
  nodesVisited: number;
  entriesExamined: number;
}

export type BatchOperation =
  | {
      readonly type: "put";
      readonly key: Uint8Array;
      readonly value: Uint8Array;
    }
  | {
      readonly type: "delete";
      readonly key: Uint8Array;
    };

export interface BPlusTreeNodeIO {
  /** @internal */
  hasCached?(ref: NodeId): boolean;
  /** @internal */
  readCost?(node: BPlusTreeNode): { readonly requests: number; readonly bytes: number } | undefined;
  /** @internal */
  stagedReference?(policy: BPlusTreeOptions): NodeId | undefined;
  /** @internal */
  writeWithPolicy?(node: BPlusTreeNode, policy: BPlusTreeOptions): Promise<NodeId>;
  readonly resources?: ResourceScope;
  read(ref: NodeId, options?: StorageReadOptions): Promise<BPlusTreeNode>;
  write(node: BPlusTreeNode): Promise<NodeId>;
}

export interface BPlusTreeOptions {
  /** @internal */ readonly leafBytes?: number;
  /** @internal */ readonly internalBytes?: number;
  /** @internal */ readonly targetOccupancy?: number;
  readonly maxKeys?: number;
  readonly maxNodeBytes?: number;
}
