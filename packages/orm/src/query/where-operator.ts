import type { EntityProperty } from "../metadata/entity-metadata.js";

type Comparable = string | number | Date;
type Scalar = string | number | boolean | Date;
export type ScalarProperty<T extends object> = Extract<
  { [K in keyof T]-?: NonNullable<T[K]> extends Scalar ? K : never }[keyof T],
  string
>;
type Present<T> = Exclude<T, null | undefined>;

export type WhereOperator<T> = {
  readonly isNull?: true;
  readonly isMissing?: true;
} & (Present<T> extends Scalar
  ? {
      readonly eq?: Present<T> | (null extends T ? null : never);
      readonly ne?: Present<T> | (null extends T ? null : never);
      readonly in?: readonly (Present<T> | (null extends T ? null : never))[];
    }
  : object) &
  (Present<T> extends Comparable
    ? {
        readonly gt?: Present<T>;
        readonly gte?: Present<T>;
        readonly lt?: Present<T>;
        readonly lte?: Present<T>;
      }
    : object);

export type WhereValue<T> =
  | (Present<T> extends Scalar ? Present<T> | (null extends T ? null : never) : never)
  | WhereOperator<T>;

export type Where<TEntity extends object> = Partial<{
  readonly [K in EntityProperty<TEntity>]: WhereValue<TEntity[K]>;
}> & {
  readonly AND?: readonly Where<TEntity>[];
  readonly OR?: readonly Where<TEntity>[];
  readonly NOT?: Where<TEntity>;
};

export type QueryComparisonOperator<T> =
  | (Present<T> extends Scalar ? "eq" | "ne" | "in" : never)
  | "isNull"
  | "isMissing"
  | (Present<T> extends Comparable ? "gt" | "gte" | "lt" | "lte" : never);

export type QueryComparisonValue<
  T,
  TOperator extends QueryComparisonOperator<T>,
> = TOperator extends "isNull" | "isMissing"
  ? never
  : TOperator extends "in"
    ? readonly (Present<T> | (null extends T ? null : never))[]
    : Present<T> | (null extends T ? null : never);
