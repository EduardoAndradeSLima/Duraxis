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
import { QueryMapper } from "./query-mapper.js";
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

type ScalarPath<T extends object, A extends Aliases> = {
  [P in Property<T, A>]: NonNullable<PropertyValue<T, A, P>> extends
    string | number | boolean | Date
    ? P
    : never;
}[Property<T, A>];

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
  readonly queryRows: (query: LogicalQuery, signal?: AbortSignal) => Promise<readonly QueryRow[]>;
  readonly queryPage: (query: LogicalQuery, signal?: AbortSignal) => Promise<QueryPage>;
  readonly count: (query: LogicalQuery, signal?: AbortSignal) => Promise<number>;
  readonly hydrate: (row: QueryRow) => TEntity;
  readonly explain: (query: LogicalQuery) => Promise<ExplainResult>;
}

interface BuilderState {
  readonly joinBatchSize?: number;
  readonly joinCacheEntries?: number;
  readonly lock?: LockOptions;
  readonly where?: QueryPredicate;
  readonly orderBy: readonly { readonly field: string; readonly direction: SortDirection }[];
  readonly projection?: readonly string[];
  readonly limit?: number;
  readonly cursor?: string;
  readonly signal?: AbortSignal;
}

export class QueryBuilder<TEntity extends object, TAlias extends Aliases = {}> {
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
  }): QueryBuilder<TEntity, TAlias> {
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
  ): QueryBuilder<TEntity, TAlias & Record<A, RelationEntity<TAlias, P>>>;

  public innerJoin<
    TTarget extends object,
    A extends string,
    P extends Extract<ScalarPath<TEntity, TAlias>, Qualified<TAlias>>,
  >(
    entity: EntityClass<TTarget>,
    alias: A extends keyof TAlias ? never : A,
    source: P,
    target: CompatibleTarget<TTarget, PropertyValue<TEntity, TAlias, P>>,
  ): QueryBuilder<TEntity, TAlias & Record<A, TTarget>>;

  public innerJoin<TTarget extends object, A extends string>(
    entity: EntityClass<TTarget>,
    alias: A extends keyof TAlias ? never : A,
    keys: readonly ExplicitKeys<TEntity, TAlias, TTarget>[],
  ): QueryBuilder<TEntity, TAlias & Record<A, TTarget>>;
  public innerJoin(
    path: string | EntityClass,
    alias: string,
    source?: string | readonly { readonly source: string; readonly target: string }[],
    target?: string,
  ): QueryBuilder<TEntity, Aliases> {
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
    ) as QueryBuilder<TEntity, Aliases>;
  }

  public leftJoin<P extends RelationPath<TAlias>, A extends string>(
    path: P,
    alias: A extends keyof TAlias ? never : A,
  ): QueryBuilder<TEntity, TAlias & Record<A, RelationEntity<TAlias, P>>>;

  public leftJoin<
    TTarget extends object,
    A extends string,
    P extends Extract<ScalarPath<TEntity, TAlias>, Qualified<TAlias>>,
  >(
    entity: EntityClass<TTarget>,
    alias: A extends keyof TAlias ? never : A,
    source: P,
    target: CompatibleTarget<TTarget, PropertyValue<TEntity, TAlias, P>>,
  ): QueryBuilder<TEntity, TAlias & Record<A, TTarget>>;

  public leftJoin<TTarget extends object, A extends string>(
    entity: EntityClass<TTarget>,
    alias: A extends keyof TAlias ? never : A,
    keys: readonly ExplicitKeys<TEntity, TAlias, TTarget>[],
  ): QueryBuilder<TEntity, TAlias & Record<A, TTarget>>;

  public leftJoin(
    path: string | EntityClass,
    alias: string,
    source?: string | readonly { readonly source: string; readonly target: string }[],
    target?: string,
  ): QueryBuilder<TEntity, Aliases> {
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
    ) as QueryBuilder<TEntity, Aliases>;
  }

  public innerJoinAndSelect<P extends RelationPath<TAlias>, A extends string>(
    path: P,
    alias: A extends keyof TAlias ? never : A,
  ): QueryBuilder<TEntity, TAlias & Record<A, RelationEntity<TAlias, P>>>;

  public innerJoinAndSelect(
    path: string | EntityClass,
    alias: string,
    source?: string,
    target?: string,
  ): QueryBuilder<TEntity, Aliases> {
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
    ) as QueryBuilder<TEntity, Aliases>;
  }

  public leftJoinAndSelect<P extends RelationPath<TAlias>, A extends string>(
    path: P,
    alias: A extends keyof TAlias ? never : A,
  ): QueryBuilder<TEntity, TAlias & Record<A, RelationEntity<TAlias, P>>>;
  public leftJoinAndSelect(
    path: string | EntityClass,
    alias: string,
    source?: string,
    target?: string,
  ): QueryBuilder<TEntity, Aliases> {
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
    ) as QueryBuilder<TEntity, Aliases>;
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
      this.state.orderBy.length ||
      this.state.projection ||
      this.state.limit !== undefined ||
      this.state.cursor !== undefined ||
      this.graph?.joins.length
    )
      throw new Error(
        "Mutation builder does not support joins, projection, ordering, pagination or limits",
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
  ): QueryBuilder<TEntity, TAlias> {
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
  ): QueryBuilder<TEntity, TAlias> {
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
  ): QueryBuilder<TEntity, TAlias> {
    return this.combine("or", (this.graph ?? this.mapper).comparison(property, operator, value[0]));
  }

  public andWhereGroup(where: Where<TEntity>): QueryBuilder<TEntity, TAlias> {
    return this.combine("and", this.mapper.where(where));
  }

  public orWhereGroup(where: Where<TEntity>): QueryBuilder<TEntity, TAlias> {
    return this.combine("or", this.mapper.where(where));
  }

  public notWhere(where: Where<TEntity>): QueryBuilder<TEntity, TAlias> {
    return this.combine("and", { type: "not", predicate: this.mapper.where(where) });
  }

  public orderBy<K extends ScalarPath<TEntity, TAlias>>(
    property: K,
    direction: SortDirection,
  ): QueryBuilder<TEntity, TAlias> {
    const field = (this.graph ?? this.mapper).field(property);

    return this.with({
      orderBy: [
        ...this.state.orderBy.filter((order) => order.field != field),
        { field, direction },
      ],
    });
  }

  public select(properties: readonly Property<TEntity, TAlias>[]): QueryBuilder<TEntity, TAlias> {
    return this.with({
      projection: properties.map((property) => {
        const field = (this.graph ?? this.mapper).field(property);
        if (field == "$id") throw new Error("Primary key is always selected");
        return field;
      }),
    });
  }

  public limit(limit: number): QueryBuilder<TEntity, TAlias> {
    return this.with({ limit });
  }

  public cursor(cursor: string): QueryBuilder<TEntity, TAlias> {
    return this.with({ cursor });
  }

  public setLock(
    mode: "pessimistic_write",
    options: Omit<LockOptions, "mode"> = {},
  ): QueryBuilder<TEntity, TAlias> {
    return this.with({ lock: { ...options, mode } });
  }

  public setOnLocked(onLocked: "wait" | "nowait" | "skip_locked"): QueryBuilder<TEntity, TAlias> {
    return this.with({ lock: { ...this.state.lock, mode: "pessimistic_write", onLocked } });
  }

  public withSignal(signal: AbortSignal): QueryBuilder<TEntity, TAlias> {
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
      ...(this.state.joinBatchSize !== undefined
        ? { joinBatchSize: this.state.joinBatchSize }
        : {}),
      ...(this.state.joinCacheEntries !== undefined
        ? { joinCacheEntries: this.state.joinCacheEntries }
        : {}),
      ...(this.graph?.joins.length
        ? { alias: this.graph.rootAlias, joins: this.graph.joins, resultMode: "roots" as const }
        : {}),
      ...(this.state.lock ? { lock: this.state.lock } : {}),
      ...(this.state.where ? { where: this.state.where } : {}),
      ...(this.state.orderBy.length ? { orderBy: this.state.orderBy } : {}),
      ...(this.state.projection ? { projection: this.state.projection } : {}),
      ...(this.state.limit == null ? {} : { limit: this.state.limit }),
      ...(this.state.cursor == null ? {} : { cursor: this.state.cursor }),
    };
  }

  private combine(type: "and" | "or", predicate: QueryPredicate): QueryBuilder<TEntity, TAlias> {
    return this.with({
      where: this.state.where ? { type, predicates: [this.state.where, predicate] } : predicate,
    });
  }

  private with(changes: Partial<BuilderState>): QueryBuilder<TEntity, TAlias> {
    return new QueryBuilder(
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
