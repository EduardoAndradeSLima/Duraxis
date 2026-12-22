import type { IndexScalar } from "../../catalog/collection-schema-model.js";
import type { LogicalQuery, QueryPredicate } from "./query.js";

export type AggregateFunction = "count" | "countDistinct" | "sum" | "avg" | "min" | "max";

export type RelationalExpression =
  | { readonly type: "field"; readonly field: string; readonly alias: string }
  | {
      readonly type: "aggregate";
      readonly function: AggregateFunction;
      readonly field: string;
      readonly alias: string;
    };

export interface RelationalSelection {
  readonly select: readonly RelationalExpression[];
  readonly groupBy?: readonly string[];
  readonly having?: QueryPredicate;
  readonly distinct?: boolean;
}

export interface AggregateQuery extends LogicalQuery {
  readonly relational: RelationalSelection;
}

export type RelationalRow = Readonly<Record<string, IndexScalar>>;
