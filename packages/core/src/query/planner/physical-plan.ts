import type { PrimaryKeyValue } from "../../generation/primary-key.js";
import type { DocumentRecord, IndexScalar } from "../../catalog/collection-schema.js";
import type { LogicalIndexRange, QueryOrder, QueryPredicate } from "../model/query.js";
import type { AccessPolicy } from "../model/query.js";
import type { LogicalJoin } from "../model/query.js";

export interface PhysicalJoin extends LogicalJoin {
  readonly sourceCollection: string;
  readonly strategy: "batched-index-join";
  readonly index: string;
  readonly batchSize: number;
  readonly cacheEntries: number;
}

interface AccessBase {
  readonly collection: string;
  readonly producedOrdering: readonly QueryOrder[];
  readonly deterministicOrdering: boolean;
}

export type PhysicalAccess =
  | (AccessBase & { readonly type: "collection-scan" })
  | (AccessBase & { readonly type: "empty" })
  | (AccessBase & {
      readonly type: "primary-multi-lookup";
      readonly ids: readonly PrimaryKeyValue[];
    })
  | (AccessBase & { readonly type: "primary-range-scan"; readonly range: LogicalIndexRange })
  | (AccessBase & {
      readonly type: "secondary-multi-lookup";
      readonly index: string;
      readonly prefix: readonly IndexScalar[];
      readonly values: readonly IndexScalar[];
    })
  | (AccessBase & { readonly type: "primary-lookup"; readonly id: PrimaryKeyValue })
  | (AccessBase & {
      readonly type: "unique-index-lookup";
      readonly index: string;
      readonly values: readonly IndexScalar[];
    })
  | (AccessBase & {
      readonly type: "secondary-index-scan";
      readonly index: string;
      readonly direction: "ASC" | "DESC";
    })
  | (AccessBase & {
      readonly type: "secondary-index-range-scan";
      readonly index: string;
      readonly prefix: readonly IndexScalar[];
      readonly range?: LogicalIndexRange;
      readonly direction: "ASC" | "DESC";
    })
  | (AccessBase & { readonly type: "union"; readonly inputs: readonly PhysicalAccess[] })
  | (AccessBase & { readonly type: "intersection"; readonly inputs: readonly PhysicalAccess[] });

export interface PhysicalPlan {
  readonly resultMode?: "rows" | "roots" | "root-ids";
  readonly alias?: string;
  readonly joins?: readonly PhysicalJoin[];
  readonly drivingPredicate?: QueryPredicate;
  readonly format: 1;
  readonly accessPolicy?: AccessPolicy;
  readonly collection: string;
  readonly access: PhysicalAccess;
  readonly appliedPredicates: readonly QueryPredicate[];
  readonly residualPredicate?: QueryPredicate;
  readonly producedOrdering: readonly QueryOrder[];
  readonly requiredOrdering: readonly QueryOrder[];
  readonly requiresSort: boolean;
  readonly limit?: number;
  readonly projection?: readonly string[];
  readonly metadata: Readonly<DocumentRecord>;
}

export interface ExplainResult {
  readonly operatorTree: ExecutionOperatorDescription;
  readonly materialization: readonly string[];
  readonly plan: PhysicalPlan;
  readonly selectedIndexes: readonly string[];
  readonly operators: readonly string[];
  readonly residualFilter: QueryPredicate | null;
}

export interface ExecutionOperatorDescription {
  readonly operator: string;
  readonly collection?: string;
  readonly alias?: string;
  readonly input?: ExecutionOperatorDescription;
}
