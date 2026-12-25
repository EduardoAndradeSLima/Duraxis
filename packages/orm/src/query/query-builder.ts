import type {
  AggregateQuery,
  RelationalSelection,
  RelationalExpression,
  RelationalRow,
  IndexScalar,
} from "@duraxis/core";
import { JoinGraph } from "./join-graph.js";
import type { EntityClass } from "../metadata/entity-metadata.js";
import { MutationQueryBuilder } from "./mutation-query-builder.js";
import type { WriteInput } from "../metadata/entity-metadata.js";
import type { MutationOptions } from "@duraxis/core";
import type { RepositoryMutationResult } from "../repository/mutation.types.js";
import type {
  ExplainResult,
  LockOptions,
  LogicalQuery,
  QueryPage,
  QueryPredicate,
  QueryRow,
} from "@duraxis/core";
import type { EntityProperty } from "../metadata/entity-metadata.js";
import type { FindPage, SortDirection } from "./find-options.js";
import type { MutationExplainResult } from "@duraxis/core";
import { mapDecryption, QueryMapper } from "./query-mapper.js";
import type {
  QueryComparisonOperator,
  QueryComparisonValue,
  ScalarProperty,
  Where,
} from "./where-operator.js";

type Aliases = Record<string, object>;

type Qualified<A extends Aliases> = {
  [K in keyof A & string]: `${K}.${EntityProperty<A[K]>}`;
}[keyof A & string];

type Property<T extends object, A extends Aliases> = EntityProperty<T> | Qualified<A>;

export type PropertyValue<
  T extends object,
  A extends Aliases,
  P extends Property<T, A>,
> = P extends keyof T
  ? T[P]
  : P extends `${infer Alias}.${infer Key}`
    ? Alias extends keyof A
      ? Key extends keyof A[Alias]
        ? A[Alias][Key]
        : never
      : never
    : never;

type Related<T> =
  NonNullable<T> extends readonly (infer E)[] ? E & object : NonNullable<T> & object;

type RelationKeys<T extends object> = {
  [K in EntityProperty<T>]: NonNullable<T[K]> extends Date | string | number | boolean | Function
    ? never
    : NonNullable<T[K]> extends object
      ? K
      : never;
}[EntityProperty<T>];

type RelationPath<A extends Aliases> = {
  [K in keyof A & string]: `${K}.${RelationKeys<A[K]>}`;
}[keyof A & string];

type RelationEntity<
  A extends Aliases,
  P extends RelationPath<A>,
> = P extends `${infer Alias}.${infer Key}`
  ? Alias extends keyof A
    ? Key extends keyof A[Alias]
      ? Related<A[Alias][Key]>
      : never
    : never
  : never;

type CompatibleTarget<T extends object, V> = {
  [K in ScalarProperty<T>]: NonNullable<T[K]> extends NonNullable<V> ? K : never;
}[ScalarProperty<T>];

export type ScalarPath<T extends object, A extends Aliases> = {
  [P in Property<T, A>]: NonNullable<PropertyValue<T, A, P>> extends
    string | number | boolean | Date
    ? P
    : never;
}[Property<T, A>];

type NumericPath<T extends object, A extends Aliases> = {
  [P in ScalarPath<T, A>]: NonNullable<PropertyValue<T, A, P>> extends number ? P : never;
}[ScalarPath<T, A>];
type Selected<T extends object, A extends Aliases, S extends Record<string, ScalarPath<T, A>>> = {
  readonly [K in keyof S]: Exclude<PropertyValue<T, A, S[K]>, undefined> | null;
};

type ExplicitKeys<T extends object, A extends Aliases, Target extends object> = {
  [P in Extract<ScalarPath<T, A>, Qualified<A>>]: {
    readonly source: P;
    readonly target: CompatibleTarget<Target, PropertyValue<T, A, P>>;
  };
}[Extract<ScalarPath<T, A>, Qualified<A>>];

export interface QueryBuilderExecutor<TEntity extends object> {
  readonly mutate?: (
    operation: "updateMany" | "deleteMany",
    predicate: QueryPredicate,
    changes: WriteInput<TEntity> | undefined,
    options: MutationOptions,
  ) => Promise<RepositoryMutationResult<TEntity>>;
  readonly explainMutation?: (
    predicate: QueryPredicate,
    operation: "update" | "delete",
    lock?: LockOptions,
  ) => Promise<MutationExplainResult>;
  readonly aggregateRows?: (
    query: AggregateQuery,
    signal?: AbortSignal,
  ) => Promise<readonly RelationalRow[]>;
  readonly aggregateStream?: (
    query: AggregateQuery,
    signal?: AbortSignal,
  ) => AsyncIterable<RelationalRow>;
  readonly queryRows: (query: LogicalQuery, signal?: AbortSignal) => Promise<readonly QueryRow[]>;
  readonly queryPage: (query: LogicalQuery, signal?: AbortSignal) => Promise<QueryPage>;
  readonly count: (query: LogicalQuery, signal?: AbortSignal) => Promise<number>;
  readonly hydrate: (row: QueryRow) => TEntity;
  readonly explain: (query: LogicalQuery) => Promise<ExplainResult>;
}

interface BuilderState {
  readonly relational?: RelationalSelection;
  readonly joinBatchSize?: number;
  readonly joinCacheEntries?: number;
  readonly lock?: LockOptions;
  readonly where?: QueryPredicate;
  readonly orderBy: readonly { readonly field: string; readonly direction: SortDirection }[];
  readonly projection?: readonly string[];
  readonly decrypt?: LogicalQuery["decrypt"];
  readonly limit?: number;
  readonly cursor?: string;
  readonly signal?: AbortSignal;
}

export class QueryBuilder<
  TEntity extends object,
  TAlias extends Aliases = {},
  TResult extends object = {},
> {
  public constructor(
    private readonly mapper: QueryMapper<TEntity>,
    private readonly executor: QueryBuilderExecutor<TEntity>,
    private readonly collection: string,
    private readonly state: BuilderState = { orderBy: [] },
    private readonly graph?: JoinGraph,
  ) {}

  public withJoinOptions(options: {
    readonly batchSize?: number;
    readonly cacheEntries?: number;
  }): QueryBuilder<TEntity, TAlias, TResult> {
    return this.with({ joinBatchSize: options.batchSize, joinCacheEntries: options.cacheEntries });
  }

  private hydrate(rows: readonly QueryRow[]): readonly TEntity[] {
    return this.graph?.joins.length
      ? this.graph.hydrate(rows, this.executor.hydrate, this.state.projection)
      : rows.map(this.executor.hydrate);
  }

  public innerJoin<P extends RelationPath<TAlias>, A extends string>(
    path: P,
    alias: A extends keyof TAlias ? never : A,
  ): QueryBuilder<TEntity, TAlias & Record<A, RelationEntity<TAlias, P>>, TResult>;

  public innerJoin<
    TTarget extends object,
    A extends string,
    P extends Extract<ScalarPath<TEntity, TAlias>, Qualified<TAlias>>,
  >(
    entity: EntityClass<TTarget>,
    alias: A extends keyof TAlias ? never : A,
    source: P,
    target: CompatibleTarget<TTarget, PropertyValue<TEntity, TAlias, P>>,
  ): QueryBuilder<TEntity, TAlias & Record<A, TTarget>, TResult>;

  public innerJoin<TTarget extends object, A extends string>(
    entity: EntityClass<TTarget>,
    alias: A extends keyof TAlias ? never : A,
    keys: readonly ExplicitKeys<TEntity, TAlias, TTarget>[],
  ): QueryBuilder<TEntity, TAlias & Record<A, TTarget>, TResult>;
  public innerJoin(
    path: string | EntityClass,
    alias: string,
    source?: string | readonly { readonly source: string; readonly target: string }[],
    target?: string,
  ): unknown {
    if (!this.graph) throw new Error("Join queries require a repository query builder");

    const graph =
      typeof path === "string"
        ? this.graph.relation(path, alias, "inner", false)
        : this.graph.explicit(path, alias, source!, target!, "inner");

    return new QueryBuilder(
      this.mapper,
      this.executor,
      this.collection,
      this.state,
      graph,
    ) as QueryBuilder<TEntity, Aliases, TResult>;
  }

  public leftJoin<P extends RelationPath<TAlias>, A extends string>(
    path: P,
    alias: A extends keyof TAlias ? never : A,
  ): QueryBuilder<TEntity, TAlias & Record<A, RelationEntity<TAlias, P>>, TResult>;

  public leftJoin<
    TTarget extends object,
    A extends string,
    P extends Extract<ScalarPath<TEntity, TAlias>, Qualified<TAlias>>,
  >(
    entity: EntityClass<TTarget>,
    alias: A extends keyof TAlias ? never : A,
    source: P,
    target: CompatibleTarget<TTarget, PropertyValue<TEntity, TAlias, P>>,
  ): QueryBuilder<TEntity, TAlias & Record<A, TTarget>, TResult>;

  public leftJoin<TTarget extends object, A extends string>(
    entity: EntityClass<TTarget>,
    alias: A extends keyof TAlias ? never : A,
    keys: readonly ExplicitKeys<TEntity, TAlias, TTarget>[],
  ): QueryBuilder<TEntity, TAlias & Record<A, TTarget>, TResult>;

  public leftJoin(
    path: string | EntityClass,
    alias: string,
    source?: string | readonly { readonly source: string; readonly target: string }[],
    target?: string,
  ): unknown {
    if (!this.graph) throw new Error("Join queries require a repository query builder");

    const graph =
      typeof path === "string"
        ? this.graph.relation(path, alias, "left", false)
        : this.graph.explicit(path, alias, source!, target!, "left");

    return new QueryBuilder(
      this.mapper,
      this.executor,
      this.collection,
      this.state,
      graph,
    ) as QueryBuilder<TEntity, Aliases, TResult>;
  }

  public innerJoinAndSelect<P extends RelationPath<TAlias>, A extends string>(
    path: P,
    alias: A extends keyof TAlias ? never : A,
  ): QueryBuilder<TEntity, TAlias & Record<A, RelationEntity<TAlias, P>>, TResult>;

  public innerJoinAndSelect(
    path: string | EntityClass,
    alias: string,
    source?: string,
    target?: string,
  ): unknown {
    if (!this.graph) throw new Error("Join queries require a repository query builder");

    const graph =
      typeof path === "string"
        ? this.graph.relation(path, alias, "inner", true)
        : this.graph.explicit(path, alias, source!, target!, "inner");

    return new QueryBuilder(
      this.mapper,
      this.executor,
      this.collection,
      this.state,
      graph,
    ) as QueryBuilder<TEntity, Aliases, TResult>;
  }

  public leftJoinAndSelect<P extends RelationPath<TAlias>, A extends string>(
    path: P,
    alias: A extends keyof TAlias ? never : A,
  ): QueryBuilder<TEntity, TAlias & Record<A, RelationEntity<TAlias, P>>, TResult>;
  public leftJoinAndSelect(
    path: string | EntityClass,
    alias: string,
    source?: string,
    target?: string,
  ): unknown {
    if (!this.graph) throw new Error("Join queries require a repository query builder");

    const graph =
      typeof path === "string"
        ? this.graph.relation(path, alias, "left", true)
        : this.graph.explicit(path, alias, source!, target!, "left");

    return new QueryBuilder(
      this.mapper,
      this.executor,
      this.collection,
      this.state,
      graph,
    ) as QueryBuilder<TEntity, Aliases, TResult>;
  }

  public update(changes: WriteInput<TEntity>): MutationQueryBuilder<TEntity> {
    return this.mutation("updateMany", changes);
  }

  public delete(): MutationQueryBuilder<TEntity> {
    return this.mutation("deleteMany");
  }

  private mutation(
    operation: "updateMany" | "deleteMany",
    changes?: WriteInput<TEntity>,
  ): MutationQueryBuilder<TEntity> {
    if (
      this.state.relational ||
      this.state.orderBy.length ||
      this.state.projection ||
      this.state.decrypt !== undefined ||
      this.state.limit !== undefined ||
      this.state.cursor !== undefined ||
      this.graph?.joins.length
    )
      throw new Error(
        "Mutation builder does not support joins, projection, ordering, pagination, limits or decryption",
      );

    const execute = this.executor.mutate,
      explain = this.executor.explainMutation;

    if (!execute || !explain) throw new Error("Mutation executor unavailable");

    return new MutationQueryBuilder(
      new QueryBuilder(this.mapper, this.executor, this.collection, this.state),
      (predicate, options) => execute(operation, predicate, changes, options),
      (predicate, lock) =>
        explain(predicate, operation === "updateMany" ? "update" : "delete", lock),
      this.state.signal,
    );
  }

  public where<
    K extends Property<TEntity, TAlias>,
    O extends QueryComparisonOperator<PropertyValue<TEntity, TAlias, K>>,
  >(
    property: K,
    operator: O,
    ...value: QueryComparisonValue<PropertyValue<TEntity, TAlias, K>, O> extends never
      ? []
      : [QueryComparisonValue<PropertyValue<TEntity, TAlias, K>, O>]
  ): QueryBuilder<TEntity, TAlias, TResult> {
    return this.with({
      where: (this.graph ?? this.mapper).comparison(property, operator, value[0]),
    });
  }

  public andWhere<
    K extends Property<TEntity, TAlias>,
    O extends QueryComparisonOperator<PropertyValue<TEntity, TAlias, K>>,
  >(
    property: K,
    operator: O,
    ...value: QueryComparisonValue<PropertyValue<TEntity, TAlias, K>, O> extends never
      ? []
      : [QueryComparisonValue<PropertyValue<TEntity, TAlias, K>, O>]
  ): QueryBuilder<TEntity, TAlias, TResult> {
    return this.combine(
      "and",
      (this.graph ?? this.mapper).comparison(property, operator, value[0]),
    );
  }

  public orWhere<
    K extends Property<TEntity, TAlias>,
    O extends QueryComparisonOperator<PropertyValue<TEntity, TAlias, K>>,
  >(
    property: K,
    operator: O,
    ...value: QueryComparisonValue<PropertyValue<TEntity, TAlias, K>, O> extends never
      ? []
      : [QueryComparisonValue<PropertyValue<TEntity, TAlias, K>, O>]
  ): QueryBuilder<TEntity, TAlias, TResult> {
    return this.combine("or", (this.graph ?? this.mapper).comparison(property, operator, value[0]));
  }

  public andWhereGroup(where: Where<TEntity>): QueryBuilder<TEntity, TAlias, TResult> {
    return this.combine("and", this.mapper.where(where));
  }

  public orWhereGroup(where: Where<TEntity>): QueryBuilder<TEntity, TAlias, TResult> {
    return this.combine("or", this.mapper.where(where));
  }

  public notWhere(where: Where<TEntity>): QueryBuilder<TEntity, TAlias, TResult> {
    return this.combine("and", { type: "not", predicate: this.mapper.where(where) });
  }

  public orderBy<K extends ScalarPath<TEntity, TAlias> | (keyof TResult & string)>(
    property: K,
    direction: SortDirection,
  ): QueryBuilder<TEntity, TAlias, TResult> {
    const field = this.state.relational?.select.some((e) => e.alias === property)
      ? property
      : (this.graph ?? this.mapper).field(property);

    return this.with({
      orderBy: [
        ...this.state.orderBy.filter((order) => order.field != field),
        { field, direction },
      ],
    });
  }

  /** @experimental Decrypt only the requested properties included in the entity projection. */
  public decrypt(
    properties: true | readonly Property<TEntity, TAlias>[],
  ): QueryBuilder<TEntity, TAlias, TResult> {
    return this.with({ decrypt: mapDecryption(properties, this.graph ?? this.mapper) });
  }

  public select<const S extends Record<string, ScalarPath<TEntity, TAlias>>>(
    properties: S,
  ): QueryBuilder<TEntity, TAlias, Selected<TEntity, TAlias, S>>;
  public select(
    properties: readonly Property<TEntity, TAlias>[],
  ): QueryBuilder<TEntity, TAlias, TResult>;
  public select(
    properties: readonly Property<TEntity, TAlias>[] | Record<string, ScalarPath<TEntity, TAlias>>,
  ): unknown {
    if (!Array.isArray(properties))
      return this.with({
        projection: undefined,
        relational: {
          ...this.state.relational,
          select: Object.entries(properties).map(([alias, property]) => ({
            type: "field",
            field: (this.graph ?? this.mapper).field(property),
            alias,
          })),
        },
      });

    return this.with({
      projection: properties.map((property) => {
        const field = (this.graph ?? this.mapper).field(property);
        if (field === "$id") throw new Error("Primary key is always selected");
        return field;
      }),
    });
  }

  public addSelect<const S extends Record<string, ScalarPath<TEntity, TAlias>>>(
    properties: S & (Extract<keyof S, keyof TResult> extends never ? unknown : never),
  ): QueryBuilder<TEntity, TAlias, TResult & Selected<TEntity, TAlias, S>> {
    return this.append(
      Object.entries(properties).map(([alias, property]) => ({
        type: "field",
        field: (this.graph ?? this.mapper).field(property),
        alias,
      })),
    );
  }

  private append<R extends object>(
    expressions: readonly RelationalExpression[],
  ): QueryBuilder<TEntity, TAlias, R> {
    if (this.state.projection)
      throw new Error("Relational queries require aliased object selections");

    const select = [...(this.state.relational?.select ?? []), ...expressions];
    const aliases = new Set<string>();

    for (const e of select) {
      if (
        typeof e.alias !== "string" ||
        e.alias.length > 64 ||
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(e.alias) ||
        ["__proto__", "constructor", "prototype"].includes(e.alias) ||
        aliases.has(e.alias)
      )
        throw new Error("Invalid, unsafe or duplicate output alias");

      aliases.add(e.alias);
    }

    return this.with<R>({
      projection: undefined,
      relational: { ...this.state.relational, select },
    });
  }

  private aggregateSelect<R extends object>(
    fn: "count" | "countDistinct" | "sum" | "avg" | "min" | "max",
    field: string,
    alias: string,
  ): QueryBuilder<TEntity, TAlias, R> {
    return this.append([
      {
        type: "aggregate",
        function: fn,
        field: field === "*" ? field : (this.graph ?? this.mapper).field(field),
        alias,
      },
    ]);
  }

  public count<A extends string>(
    field: ScalarPath<TEntity, TAlias> | "*",
    alias: A extends keyof TResult ? never : A,
  ): QueryBuilder<TEntity, TAlias, TResult & Record<A, number>> {
    return this.aggregateSelect("count", field, alias);
  }

  public countDistinct<A extends string>(
    field: ScalarPath<TEntity, TAlias>,
    alias: A extends keyof TResult ? never : A,
  ): QueryBuilder<TEntity, TAlias, TResult & Record<A, number>> {
    return this.aggregateSelect("countDistinct", field, alias);
  }

  public sum<A extends string>(
    field: NumericPath<TEntity, TAlias>,
    alias: A extends keyof TResult ? never : A,
  ): QueryBuilder<TEntity, TAlias, TResult & Record<A, number | null>> {
    return this.aggregateSelect("sum", field, alias);
  }

  public avg<A extends string>(
    field: NumericPath<TEntity, TAlias>,
    alias: A extends keyof TResult ? never : A,
  ): QueryBuilder<TEntity, TAlias, TResult & Record<A, number | null>> {
    return this.aggregateSelect("avg", field, alias);
  }

  public min<P extends ScalarPath<TEntity, TAlias>, A extends string>(
    field: P,
    alias: A extends keyof TResult ? never : A,
  ): QueryBuilder<
    TEntity,
    TAlias,
    TResult & Record<A, Exclude<PropertyValue<TEntity, TAlias, P>, undefined> | null>
  > {
    return this.aggregateSelect("min", field, alias);
  }

  public max<P extends ScalarPath<TEntity, TAlias>, A extends string>(
    field: P,
    alias: A extends keyof TResult ? never : A,
  ): QueryBuilder<
    TEntity,
    TAlias,
    TResult & Record<A, Exclude<PropertyValue<TEntity, TAlias, P>, undefined> | null>
  > {
    return this.aggregateSelect("max", field, alias);
  }

  public groupBy(
    fields: readonly ScalarPath<TEntity, TAlias>[],
  ): QueryBuilder<TEntity, TAlias, TResult> {
    return this.with({
      relational: {
        select: this.state.relational?.select ?? [],
        ...this.state.relational,
        groupBy: fields.map((f) => (this.graph ?? this.mapper).field(f)),
      },
    });
  }

  public addGroupBy(
    fields: readonly ScalarPath<TEntity, TAlias>[],
  ): QueryBuilder<TEntity, TAlias, TResult> {
    return this.with({
      relational: {
        select: this.state.relational?.select ?? [],
        ...this.state.relational,
        groupBy: [
          ...(this.state.relational?.groupBy ?? []),
          ...fields.map((f) => (this.graph ?? this.mapper).field(f)),
        ],
      },
    });
  }

  private havingPredicate(field: string, operator: string, value: unknown): QueryPredicate {
    if (operator === "isNull" || operator === "isMissing") return { type: operator, field };

    if (operator === "in")
      return {
        type: "in",
        field,
        values: Array.isArray(value)
          ? (value.map((item) =>
              item instanceof Date ? new Date(item.getTime()) : item,
            ) as readonly IndexScalar[])
          : (() => {
              throw new Error("HAVING IN requires an array");
            })(),
      };

    if (!["eq", "ne", "gt", "gte", "lt", "lte"].includes(operator))
      throw new Error("Invalid HAVING operator");

    return { type: "comparison", field, operator: operator as "eq", value: value as IndexScalar };
  }

  private withHaving(
    type: "replace" | "and" | "or",
    predicate: QueryPredicate,
  ): QueryBuilder<TEntity, TAlias, TResult> {
    const previous = this.state.relational?.having;
    return this.with({
      relational: {
        select: this.state.relational?.select ?? [],
        ...this.state.relational,
        having:
          type === "replace" || !previous ? predicate : { type, predicates: [previous, predicate] },
      },
    });
  }

  public having<K extends keyof TResult & string, O extends QueryComparisonOperator<TResult[K]>>(
    field: K,
    operator: O,
    ...value: QueryComparisonValue<TResult[K], O> extends never
      ? []
      : [QueryComparisonValue<TResult[K], O>]
  ): QueryBuilder<TEntity, TAlias, TResult> {
    return this.withHaving("replace", this.havingPredicate(field, operator, value[0]));
  }

  public andHaving<K extends keyof TResult & string, O extends QueryComparisonOperator<TResult[K]>>(
    field: K,
    operator: O,
    ...value: QueryComparisonValue<TResult[K], O> extends never
      ? []
      : [QueryComparisonValue<TResult[K], O>]
  ): QueryBuilder<TEntity, TAlias, TResult> {
    return this.withHaving("and", this.havingPredicate(field, operator, value[0]));
  }

  public orHaving<K extends keyof TResult & string, O extends QueryComparisonOperator<TResult[K]>>(
    field: K,
    operator: O,
    ...value: QueryComparisonValue<TResult[K], O> extends never
      ? []
      : [QueryComparisonValue<TResult[K], O>]
  ): QueryBuilder<TEntity, TAlias, TResult> {
    return this.withHaving("or", this.havingPredicate(field, operator, value[0]));
  }

  public distinct(enabled = true): QueryBuilder<TEntity, TAlias, TResult> {
    return this.with({
      relational: {
        select: this.state.relational?.select ?? [],
        ...this.state.relational,
        distinct: enabled,
      },
    });
  }

  private rawQuery(): AggregateQuery {
    const query = this.toLogicalQuery();

    if (!query.relational)
      throw new Error("Raw queries require aliased selection or aggregate expressions");

    return { ...query, relational: query.relational };
  }

  public async getRawMany(): Promise<readonly TResult[]> {
    if (!this.executor.aggregateRows) throw new Error("Relational executor unavailable");

    return (await this.executor.aggregateRows(
      this.rawQuery(),
      this.state.signal,
    )) as readonly TResult[];
  }

  public async getRawOne(): Promise<TResult | null> {
    return (await this.with({ limit: 1 }).getRawMany())[0] ?? null;
  }

  public streamRaw(): AsyncIterable<TResult> {
    if (!this.executor.aggregateStream) throw new Error("Relational executor unavailable");

    return this.executor.aggregateStream(
      this.rawQuery(),
      this.state.signal,
    ) as AsyncIterable<TResult>;
  }

  public limit(limit: number): QueryBuilder<TEntity, TAlias, TResult> {
    return this.with({ limit });
  }

  public cursor(cursor: string): QueryBuilder<TEntity, TAlias, TResult> {
    return this.with({ cursor });
  }

  public setLock(
    mode: "pessimistic_write",
    options: Omit<LockOptions, "mode"> = {},
  ): QueryBuilder<TEntity, TAlias, TResult> {
    return this.with({ lock: { ...options, mode } });
  }

  public setOnLocked(
    onLocked: "wait" | "nowait" | "skip_locked",
  ): QueryBuilder<TEntity, TAlias, TResult> {
    return this.with({ lock: { ...this.state.lock, mode: "pessimistic_write", onLocked } });
  }

  public withSignal(signal: AbortSignal): QueryBuilder<TEntity, TAlias, TResult> {
    return this.with({ signal });
  }

  public async getMany(): Promise<readonly TEntity[]> {
    const rows = await this.executor.queryRows(this.toLogicalQuery(), this.state.signal);
    return this.hydrate(rows);
  }

  public async getOne(): Promise<TEntity | null> {
    const rows = await this.executor.queryRows(
      { ...this.toLogicalQuery(), limit: 1 },
      this.state.signal,
    );

    return this.hydrate(rows)[0] ?? null;
  }

  public async getCount(): Promise<number> {
    const query = this.toLogicalQuery();

    return this.executor.count(
      {
        ...query,
        ...(query.joins?.length ? { resultMode: "root-ids" as const } : {}),
        limit: undefined,
        cursor: undefined,
        orderBy: undefined,
        projection: undefined,
        decrypt: undefined,
        relational: undefined,
        ...(query.lock ? { lock: query.lock } : {}),
        ...(query.where ? { where: query.where } : {}),
      },
      this.state.signal,
    );
  }

  public async getPage(): Promise<FindPage<TEntity>> {
    const page = await this.executor.queryPage(this.toLogicalQuery(), this.state.signal);
    return { items: this.hydrate(page.rows), nextCursor: page.nextCursor };
  }

  public explain(): Promise<ExplainResult> {
    return this.executor.explain(this.toLogicalQuery());
  }

  public toLogicalQuery(): LogicalQuery {
    return {
      collection: this.collection,
      ...(this.state.relational ? { relational: this.state.relational } : {}),
      ...(this.state.joinBatchSize !== undefined
        ? { joinBatchSize: this.state.joinBatchSize }
        : {}),
      ...(this.state.joinCacheEntries !== undefined
        ? { joinCacheEntries: this.state.joinCacheEntries }
        : {}),
      ...(this.graph?.joins.length
        ? {
            alias: this.graph.rootAlias,
            joins: this.graph.joins,
            resultMode: this.state.relational ? ("rows" as const) : ("roots" as const),
          }
        : {}),
      ...(this.state.lock ? { lock: this.state.lock } : {}),
      ...(this.state.where ? { where: this.state.where } : {}),
      ...(this.state.orderBy.length ? { orderBy: this.state.orderBy } : {}),
      ...(this.state.projection ? { projection: this.state.projection } : {}),
      ...(this.state.decrypt !== undefined ? { decrypt: this.state.decrypt } : {}),
      ...(this.state.limit == null ? {} : { limit: this.state.limit }),
      ...(this.state.cursor == null ? {} : { cursor: this.state.cursor }),
    };
  }

  private combine(
    type: "and" | "or",
    predicate: QueryPredicate,
  ): QueryBuilder<TEntity, TAlias, TResult> {
    return this.with({
      where: this.state.where ? { type, predicates: [this.state.where, predicate] } : predicate,
    });
  }

  private with<R extends object = TResult>(
    changes: Partial<BuilderState>,
  ): QueryBuilder<TEntity, TAlias, R> {
    return new QueryBuilder<TEntity, TAlias, R>(
      this.mapper,
      this.executor,
      this.collection,
      {
        ...this.state,
        ...changes,
      },
      this.graph,
    );
  }
}
