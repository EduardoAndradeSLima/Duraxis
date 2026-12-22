import type { LockOptions } from "../../concurrency/record-lock-manager.js";
import type { PrimaryKeyValue } from "../../generation/primary-key.js";
import type { IndexScalar, IndexOrder } from "../../catalog/collection-schema-model.js";
import { RelationalSelection } from "./relational.js";

export type ComparisonOperator = "eq" | "ne" | "gt" | "gte" | "lt" | "lte";

export type QueryPredicate =
  | {
      readonly type: "comparison";
      readonly field: string;
      readonly operator: ComparisonOperator;
      readonly value: IndexScalar;
    }
  | { readonly type: "in"; readonly field: string; readonly values: readonly IndexScalar[] }
  | { readonly type: "isNull"; readonly field: string }
  | { readonly type: "isMissing"; readonly field: string }
  | { readonly type: "and"; readonly predicates: readonly QueryPredicate[] }
  | { readonly type: "or"; readonly predicates: readonly QueryPredicate[] }
  | { readonly type: "not"; readonly predicate: QueryPredicate };

export interface QueryOrder {
  readonly field: string;
  readonly direction: IndexOrder;
}

export interface LogicalIndexRange {
  readonly gt?: IndexScalar;
  readonly gte?: IndexScalar;
  readonly lt?: IndexScalar;
  readonly lte?: IndexScalar;
}

export type AccessPolicy = "allow-scan" | "require-index";

export interface LogicalJoin {
  readonly type: "inner" | "left";
  readonly source: string;
  readonly alias: string;
  readonly collection: string;
  readonly keys: readonly { readonly source: string; readonly target: string }[];
  readonly on?: QueryPredicate;
}

export interface LogicalQuery {
  readonly relational?: RelationalSelection;
  readonly alias?: string;
  readonly joins?: readonly LogicalJoin[];
  readonly joinBatchSize?: number;
  readonly joinCacheEntries?: number;
  readonly resultMode?: "rows" | "roots" | "root-ids";
  readonly accessPolicy?: AccessPolicy;
  readonly lock?: LockOptions;
  readonly collection: string;
  readonly where?: QueryPredicate;
  readonly orderBy?: readonly QueryOrder[];
  readonly projection?: readonly string[];
  /** @experimental Decrypt selected encrypted fields in the result. */
  readonly decrypt?: true | readonly string[];
  readonly limit?: number;
  readonly cursor?: string;
}

export type AccessPath =
  | {
      readonly type: "primary-multi-lookup";
      readonly collection: string;
      readonly ids: readonly PrimaryKeyValue[];
    }
  | {
      readonly type: "primary-range-scan";
      readonly collection: string;
      readonly range: LogicalIndexRange;
    }
  | {
      readonly type: "secondary-multi-lookup";
      readonly collection: string;
      readonly index: string;
      readonly prefix: readonly IndexScalar[];
      readonly values: readonly IndexScalar[];
    }
  | {
      readonly type: "collection-scan";
      readonly collection: string;
      readonly direction?: IndexOrder;
    }
  | { readonly type: "primary-lookup"; readonly collection: string; readonly id: PrimaryKeyValue }
  | {
      readonly type: "unique-index-lookup";
      readonly collection: string;
      readonly index: string;
      readonly values: readonly IndexScalar[];
    }
  | {
      readonly type: "secondary-index-scan";
      readonly collection: string;
      readonly index: string;
      readonly direction?: IndexOrder;
    }
  | {
      readonly type: "secondary-index-range-scan";
      readonly collection: string;
      readonly index: string;
      readonly prefix?: readonly IndexScalar[];
      readonly range?: LogicalIndexRange;
      readonly gt?: readonly IndexScalar[];
      readonly gte?: readonly IndexScalar[];
      readonly lt?: readonly IndexScalar[];
      readonly lte?: readonly IndexScalar[];
      readonly direction?: IndexOrder;
    };
