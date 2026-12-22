import type { BPlusTreeNode } from "../../indexes/bptree/bptree-node.js";
import type { BPlusTreeOptions } from "../../indexes/bptree/bptree-node.js";
import type { IndexPageCodec, IndexPagePolicy } from "./physical-codec.js";
export type { IndexPageCodec, IndexPagePolicy } from "./physical-codec.js";

export interface IndexStorageStrategy {
  validateNodePolicy?(reference: string, node: BPlusTreeNode): void;
  withPolicy?(policy: IndexPagePolicy): IndexStorageStrategy;
  candidatePolicies?(): readonly IndexPagePolicy[];
  planReorganization?(
    root: string,
    candidates: IndexPagePolicy | readonly IndexPagePolicy[],
    workload: {
      entries: number;
      entryBytes: number;
      maintenanceBytes: number;
      elapsedMs: number;
      maxBytes: number;
      horizon: number;
      horizonMonths?: number;
    },
  ): {
    approved: boolean;
    policy: IndexPagePolicy;
    reason: string;
    confidence?: number;
    expectedBenefit?: number;
    candidates?: readonly unknown[];
  };
  observe?(event: {
    readonly pointReads?: number;
    readonly rangeRows?: number;
    readonly writes?: number;
    readonly entryBytes?: number;
    readonly cacheHit?: boolean;
    readonly pageReads?: number;
    readonly readBytes?: number;
    readonly keyBytes?: number;
    readonly valueBytes?: number;
  }): void;
  forRoot?(root: string | null, entryBytes?: number): IndexStorageStrategy;
  forIndex?(name: string): IndexStorageStrategy;
  readonly pages: IndexPageCodec;
  resolvePagePolicy(options?: BPlusTreeOptions): IndexPagePolicy;
}
