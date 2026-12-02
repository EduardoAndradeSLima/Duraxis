import type {
  MutationExplainResult,
  LockOptions,
  MutationOptions,
  QueryPredicate,
} from "@duraxis/core";
import type { EntityProperty } from "../metadata/entity-metadata.js";
import type { RepositoryMutationResult } from "../repository/mutation.types.js";
import type { QueryBuilder, PropertyValue } from "./query-builder.js";
import type { QueryComparisonOperator, QueryComparisonValue, Where } from "./where-operator.js";

export class MutationQueryBuilder<TEntity extends object> {
  public constructor(
    private readonly query: QueryBuilder<TEntity>,
    private readonly action: (
      predicate: QueryPredicate,
      options: MutationOptions,
    ) => Promise<RepositoryMutationResult<TEntity>>,
    private readonly describe: (
      predicate: QueryPredicate,
      lock?: LockOptions,
    ) => Promise<MutationExplainResult>,
    private readonly signal?: AbortSignal,
  ) {}

  private with(query: QueryBuilder<TEntity>, signal = this.signal): MutationQueryBuilder<TEntity> {
    return new MutationQueryBuilder(query, this.action, this.describe, signal);
  }

  public where<
    K extends EntityProperty<TEntity>,
    O extends QueryComparisonOperator<PropertyValue<TEntity, {}, K>>,
  >(
    property: K,
    operator: O,
    ...value: QueryComparisonValue<PropertyValue<TEntity, {}, K>, O> extends never
      ? []
      : [QueryComparisonValue<PropertyValue<TEntity, {}, K>, O>]
  ): MutationQueryBuilder<TEntity> {
    return this.with(this.query.where(property, operator, ...value));
  }

  public andWhere<
    K extends EntityProperty<TEntity>,
    O extends QueryComparisonOperator<PropertyValue<TEntity, {}, K>>,
  >(
    property: K,
    operator: O,
    ...value: QueryComparisonValue<PropertyValue<TEntity, {}, K>, O> extends never
      ? []
      : [QueryComparisonValue<PropertyValue<TEntity, {}, K>, O>]
  ): MutationQueryBuilder<TEntity> {
    return this.with(this.query.andWhere(property, operator, ...value));
  }

  public orWhere<
    K extends EntityProperty<TEntity>,
    O extends QueryComparisonOperator<PropertyValue<TEntity, {}, K>>,
  >(
    property: K,
    operator: O,
    ...value: QueryComparisonValue<PropertyValue<TEntity, {}, K>, O> extends never
      ? []
      : [QueryComparisonValue<PropertyValue<TEntity, {}, K>, O>]
  ): MutationQueryBuilder<TEntity> {
    return this.with(this.query.orWhere(property, operator, ...value));
  }

  public andWhereGroup(where: Where<TEntity>): MutationQueryBuilder<TEntity> {
    return this.with(this.query.andWhereGroup(where));
  }

  public orWhereGroup(where: Where<TEntity>): MutationQueryBuilder<TEntity> {
    return this.with(this.query.orWhereGroup(where));
  }

  public notWhere(where: Where<TEntity>): MutationQueryBuilder<TEntity> {
    return this.with(this.query.notWhere(where));
  }

  public setLock(
    mode: "pessimistic_write",
    options: Omit<LockOptions, "mode"> = {},
  ): MutationQueryBuilder<TEntity> {
    return this.with(this.query.setLock(mode, options));
  }

  public setOnLocked(onLocked: "wait" | "nowait" | "skip_locked"): MutationQueryBuilder<TEntity> {
    return this.with(this.query.setOnLocked(onLocked));
  }

  public withSignal(signal: AbortSignal): MutationQueryBuilder<TEntity> {
    return this.with(this.query.withSignal(signal), signal);
  }

  private predicate(): QueryPredicate {
    const query = this.query.toLogicalQuery();
    if (!query.where) throw new Error("Mutation requires a predicate");
    return query.where;
  }

  public execute(options: MutationOptions = {}): Promise<RepositoryMutationResult<TEntity>> {
    return this.action(this.predicate(), {
      ...options,
      signal: options.signal ?? this.signal,
      lock: options.lock ?? this.query.toLogicalQuery().lock,
    });
  }

  public explain(): Promise<MutationExplainResult> {
    return this.describe(this.predicate(), this.query.toLogicalQuery().lock);
  }
}
