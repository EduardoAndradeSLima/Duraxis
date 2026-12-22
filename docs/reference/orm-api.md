<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# @duraxis/orm API reference

Generated from public exports at the documentation baseline. Application entry points are marked separately from engine/extension types. Signatures retain options and return types; follow linked adoption and lifecycle guidance before using low-level exports. Receive Transaction from a database callback rather than constructing it manually; QueryContext, planners, mappers and ownership internals are extension surfaces. Native getters are shown as accessors and static factories remain static.

## BatchDelete

Engine/extension or supporting type. [Declaration](../../packages/orm/src/repository/mutation.types.ts).

```ts
export type BatchDelete<TEntity extends object> = RecordSelector<TEntity>;
```

## BatchInput

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation.types.ts).

```ts
export type BatchInput<T> = Iterable<T> | AsyncIterable<T>;
```

## BatchMutationOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation.types.ts).

```ts
export interface BatchMutationOptions extends MutationOptions {
  /** Atomic by default. Chunked mode commits independently in input order.
   * Duplicate targets across chunks are applied again; counts are summed per chunk.
   * Core transactions accept only atomic execution.
   */
  readonly mode?: "atomic" | "chunked";
  readonly batchSize?: number;
}
```

## BatchUpdate

Engine/extension or supporting type. [Declaration](../../packages/orm/src/repository/mutation.types.ts).

```ts
export type BatchUpdate<TEntity extends object> = RecordSelector<TEntity> & {
  readonly changes: WriteInput<TEntity>;
};
```

## ChunkMutationError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/repository/mutation.types.ts).

```ts
class ChunkMutationError extends Error {
  constructor(
    committedChunks: number,
    committedOperations: number,
    result: MutationResult,
    cause: unknown,
  );
}
```

## Column

Application API. [Declaration](../../packages/orm/src/decorators/column.decorator.ts).

```ts
function Column(options: ColumnOptions): PropertyDecorator;
```

## ColumnMetadata

Engine/extension or supporting type. [Declaration](../../packages/orm/src/metadata/entity-metadata.ts).

```ts
export interface ColumnMetadata<TEntity extends object = object> extends FieldDefinition {
  readonly property: EntityProperty<TEntity>;
  readonly field: string;
  readonly type: FieldType;
  readonly required: boolean;
  readonly nullable: boolean;
}
```

## ColumnOptions

Engine/extension or supporting type. [Declaration](../../packages/orm/src/metadata/entity-metadata.ts).

```ts
export interface ColumnOptions extends FieldDefinition {
  readonly name?: string;
}
```

## CommitOutcomeUnknownError

Engine/extension or supporting type. [Declaration](../../packages/core/src/errors/commit-outcome-unknown.error.ts).

```ts
class CommitOutcomeUnknownError extends Error {
  transactionId: string;
  constructor(transactionId: string, cause: unknown);
}
```

## CompositeIndexField

Engine/extension or supporting type. [Declaration](../../packages/orm/src/decorators/index.decorator.ts).

```ts
export interface CompositeIndexField {
  readonly property: string;
  readonly order?: "ASC" | "DESC";
}
```

## CompositeIndexOptions

Engine/extension or supporting type. [Declaration](../../packages/orm/src/decorators/index.decorator.ts).

```ts
export interface CompositeIndexOptions {
  readonly unique?: boolean;
}
```

## CreateDateColumn

Application API. [Declaration](../../packages/orm/src/decorators/primary-column.decorator.ts).

```ts
function CreateDateColumn(
  options?: Omit<ColumnOptions, "type" | "default" | "generated" | "onUpdate">,
): PropertyDecorator;
```

## createORM

Application API. [Declaration](../../packages/orm/src/database/create-orm.ts).

```ts
function createORM(config: DuraxisConfiguration, name?: string): Promise<DuraxisORM>;
```

## DeleteResult

Engine/extension or supporting type. [Declaration](../../packages/orm/src/repository/mutation.types.ts).

```ts
export type DeleteResult<TEntity extends object = object> = RepositoryMutationResult<TEntity>;
```

## discoverEntities

Engine/extension or supporting type. [Declaration](../../packages/orm/src/discovery.ts).

```ts
function discoverEntities(
  config: DuraxisConnectionOptions,
  importer?: (url: URL) => Promise<unknown>,
): Promise<readonly EntityClass[]>;
```

## DuplicateMutationTargetError

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation.types.ts).

```ts
class DuplicateMutationTargetError extends Error {
  constructor();
}
```

## DuplicateRecordError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/errors/index.ts).

```ts
class DuplicateRecordError extends DuraxisOrmError {}
```

## DuraxisORM

Application API. [Declaration](../../packages/orm/src/database/duraxis-orm.ts).

```ts
class DuraxisORM {
  #registry: MetadataRegistry;
  #repositories: Map<Function, unknown>;
  #lifecycle: Lifecycle;
  #initialization: Promise<void>;
  #closing: Promise<void>;
  #resourcesClosed: boolean;
  constructor(options: DuraxisOrmOptions);
  initialize(): Promise<void>;
  getRepository<TEntity extends object>(entity: EntityClass<TEntity>): Repository<TEntity>;
  transaction<TResult>(
    callback: (manager: TransactionContext) => Promise<TResult> | TResult,
    options?: LockOptions & { concurrency?: TransactionConcurrency },
  ): Promise<TResult>;
  resolveCommitOutcome(transactionId: string): Promise<"COMMITTED" | "NOT_COMMITTED" | "UNKNOWN">;
  explainConfiguration(): EffectivePhysicalConfiguration;
  close(): Promise<void>;
  get metadata(): MetadataRegistry;
}
```

## DuraxisOrmError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/errors/index.ts).

```ts
class DuraxisOrmError extends Error {
  constructor(message: string, options?: ErrorOptions);
}
```

## DuraxisOrmOptions

Engine/extension or supporting type. [Declaration](../../packages/orm/src/database/orm-options.ts).

```ts
export interface DuraxisOrmOptions {
  readonly transactions?: LockOptions & {
    concurrency?: TransactionConcurrency;
  };
  readonly database: DuraxisDatabase;
  readonly entities: readonly EntityClass[];
  readonly schema?: {
    readonly mode: SchemaMode;
  };
  readonly closeDatabase?: boolean;
  readonly closeStorage?: boolean;
}
```

## Entity

Application API. [Declaration](../../packages/orm/src/decorators/entity.decorator.ts).

```ts
function Entity(name?: string): ClassDecorator;
```

## EntityClass

Engine/extension or supporting type. [Declaration](../../packages/orm/src/metadata/entity-metadata.ts).

```ts
export type EntityClass<TEntity extends object = object> = new (...args: never[]) => TEntity;
```

## EntityHydrator

Engine/extension or supporting type. [Declaration](../../packages/orm/src/mapping/entity-hydrator.ts).

```ts
class EntityHydrator<TEntity extends object> {
  constructor<TEntity extends object>(
    metadata: EntityMetadata<TEntity>,
    transformer?: ValueTransformer,
  );
  hydrate(id: PrimaryKeyValue, document: DocumentRecord): TEntity;
  create(data: Partial<TEntity>): TEntity;
}
```

## EntityMapper

Engine/extension or supporting type. [Declaration](../../packages/orm/src/mapping/entity-mapper.ts).

```ts
class EntityMapper<TEntity extends object> {
  #transformer: ValueTransformer;
  #hydrator: EntityHydrator<TEntity>;
  constructor<TEntity extends object>(metadata: EntityMetadata<TEntity>);
  create(data: Partial<TEntity>): TEntity;
  serialize(entity: Partial<TEntity>): SerializedEntity;
  hydrate(id: PrimaryKeyValue, document: DocumentRecord): TEntity;
}
```

## EntityMetadata

Engine/extension or supporting type. [Declaration](../../packages/orm/src/metadata/entity-metadata.ts).

```ts
class EntityMetadata<TEntity extends object = object> {
  #byProperty: ReadonlyMap<string, ColumnMetadata<TEntity>>;
  #byField: ReadonlyMap<string, ColumnMetadata<TEntity>>;
  entity: EntityClass<TEntity>;
  collection: string;
  primaryKey: Extract<
    { [K in keyof TEntity]-?: TEntity[K] extends Function ? never : K }[keyof TEntity],
    string
  >;
  columns: readonly ColumnMetadata<TEntity>[];
  indexes: readonly IndexMetadata<TEntity>[];
  relations: readonly RelationMetadata<TEntity>[];
  constructor<TEntity extends object = object>(options: {
    readonly entity: EntityClass<TEntity>;
    readonly collection: string;
    readonly primaryKey: EntityProperty<TEntity>;
    readonly columns: readonly ColumnMetadata<TEntity>[];
    readonly indexes: readonly IndexMetadata<TEntity>[];
    readonly relations?: readonly RelationMetadata<TEntity>[];
  });
  columnForProperty(property: string): ColumnMetadata<TEntity> | undefined;
  columnForField(field: string): ColumnMetadata<TEntity> | undefined;
  relationForProperty(property: string): RelationMetadata<TEntity> | undefined;
}
```

## EntityNotRegisteredError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/errors/index.ts).

```ts
class EntityNotRegisteredError extends DuraxisOrmError {
  constructor(entity: Function);
}
```

## EntityProperty

Engine/extension or supporting type. [Declaration](../../packages/orm/src/metadata/entity-metadata.ts).

```ts
export type EntityProperty<TEntity extends object> = Extract<
  {
    [K in keyof TEntity]-?: TEntity[K] extends Function ? never : K;
  }[keyof TEntity],
  string
>;
```

## exportSchema

Engine/extension or supporting type. [Declaration](../../packages/orm/src/schema/schema-exporter.ts).

```ts
function exportSchema(entities: readonly EntityClass[]): readonly CollectionDefinition[];
```

## FindOptions

Engine/extension or supporting type. [Declaration](../../packages/orm/src/query/find-options.ts).

```ts
export interface FindOptions<TEntity extends object> {
  readonly lock?: LockOptions & {
    readonly mode: "pessimistic_write";
  };
  readonly where?: Where<TEntity>;
  readonly orderBy?: Partial<Record<ScalarProperty<TEntity>, SortDirection>>;
  readonly projection?: readonly EntityProperty<TEntity>[];
  /** @experimental Decrypt selected encrypted properties of the root entity. */
  readonly decrypt?: true | readonly EntityProperty<TEntity>[];
  readonly limit?: number;
  readonly cursor?: string;
  readonly signal?: AbortSignal;
  readonly relations?: Relations<TEntity>;
}
```

## FindPage

Engine/extension or supporting type. [Declaration](../../packages/orm/src/query/find-options.ts).

```ts
export interface FindPage<TEntity extends object> {
  readonly items: readonly TEntity[];
  readonly nextCursor: string | null;
}
```

## Index

Application API. [Declaration](../../packages/orm/src/decorators/index.decorator.ts).

```ts
function Index(options?: PropertyIndexOptions): PropertyDecorator;
function Index(
  name: string,
  fields: readonly CompositeIndexField[],
  options?: CompositeIndexOptions,
): ClassDecorator;
function Index(
  nameOrOptions?: string | PropertyIndexOptions,
  fields?: readonly CompositeIndexField[],
  compositeOptions?: CompositeIndexOptions,
): PropertyDecorator | ClassDecorator;
```

## IndexFieldMetadata

Engine/extension or supporting type. [Declaration](../../packages/orm/src/metadata/entity-metadata.ts).

```ts
export interface IndexFieldMetadata<TEntity extends object = object> {
  readonly property: EntityProperty<TEntity>;
  readonly field: string;
  readonly order: IndexOrder;
}
```

## IndexMetadata

Engine/extension or supporting type. [Declaration](../../packages/orm/src/metadata/entity-metadata.ts).

```ts
export interface IndexMetadata<TEntity extends object = object> {
  readonly name: string;
  readonly unique: boolean;
  readonly fields: readonly IndexFieldMetadata<TEntity>[];
}
```

## IndexRequiredError

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/access-policy.ts).

```ts
class IndexRequiredError extends Error {
  collection: string;
  reason: string;
  operation: string;
  predicateFields: readonly string[];
  constructor(
    collection: string,
    reason: string,
    operation?: string,
    predicateFields?: readonly string[],
  );
}
```

## InvalidColumnError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/errors/index.ts).

```ts
class InvalidColumnError extends DuraxisOrmError {}
```

## InvalidMetadataError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/errors/index.ts).

```ts
class InvalidMetadataError extends DuraxisOrmError {}
```

## InvalidQueryError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/errors/index.ts).

```ts
class InvalidQueryError extends DuraxisOrmError {}
```

## isDuraxisEntity

Engine/extension or supporting type. [Declaration](../../packages/orm/src/discovery.ts).

```ts
function isDuraxisEntity(value: unknown): value is EntityClass;
```

## JoinTable

Application API. [Declaration](../../packages/orm/src/decorators/relation.decorators.ts).

```ts
function JoinTable(options: JoinTableOptions): PropertyDecorator;
```

## JoinTableMetadata

Engine/extension or supporting type. [Declaration](../../packages/orm/src/metadata/entity-metadata.ts).

```ts
export interface JoinTableMetadata {
  readonly name: string;
  readonly ownerField: string;
  readonly inverseField: string;
}
```

## JoinTableOptions

Engine/extension or supporting type. [Declaration](../../packages/orm/src/decorators/relation.decorators.ts).

```ts
export interface JoinTableOptions {
  readonly name: string;
  readonly joinColumn?: string;
  readonly inverseJoinColumn?: string;
}
```

## JsonValue

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/generated-value.ts).

```ts
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | {
      [key: string]: JsonValue;
    };
```

## ManyToMany

Application API. [Declaration](../../packages/orm/src/decorators/relation.decorators.ts).

```ts
function ManyToMany<TTarget extends object>(
  target: TargetFactory<TTarget>,
  inverse: Selector<TTarget>,
): PropertyDecorator;
```

## ManyToOne

Application API. [Declaration](../../packages/orm/src/decorators/relation.decorators.ts).

```ts
function ManyToOne<TTarget extends object>(
  target: TargetFactory<TTarget>,
  options: OwningRelationOptions,
): PropertyDecorator;
```

## MetadataRegistry

Engine/extension or supporting type. [Declaration](../../packages/orm/src/metadata/metadata-registry.ts).

```ts
class MetadataRegistry {
  #metadata: Map<Function, unknown>;
  #collections: Map<string, Function>;
  #finalized: boolean;
  constructor(entities?: readonly EntityClass[]);
  register<TEntity extends object>(entity: EntityClass<TEntity>): EntityMetadata<TEntity>;
  finalize(): this;
  get<TEntity extends object>(entity: EntityClass<TEntity>): EntityMetadata<TEntity>;
  has(entity: Function): boolean;
  all(): readonly EntityMetadata[];
  get finalized(): boolean;
}
```

## MissingPrimaryKeyError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/errors/index.ts).

```ts
class MissingPrimaryKeyError extends InvalidMetadataError {}
```

## MultipleRecordsFoundError

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation.types.ts).

```ts
class MultipleRecordsFoundError extends Error {
  constructor(collection: string);
}
```

## MutationOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation.types.ts).

```ts
export interface MutationOptions {
  readonly signal?: AbortSignal;
  /** Safety limit for the whole invocation; independent chunk counts are summed. */
  readonly maxAffectedRows?: number;
  /** Updates return post-write values; deletes return protected pre-delete values. */
  readonly returning?: "none" | "ids" | "entities";
  readonly lock?: LockOptions;
}
```

## MutationQueryBuilder

Engine/extension or supporting type. [Declaration](../../packages/orm/src/query/mutation-query-builder.ts).

```ts
class MutationQueryBuilder<TEntity extends object> {
  constructor<TEntity extends object>(
    query: QueryBuilder<TEntity>,
    action: (
      predicate: QueryPredicate,
      options: MutationOptions,
    ) => Promise<RepositoryMutationResult<TEntity>>,
    describe: (predicate: QueryPredicate, lock?: LockOptions) => Promise<MutationExplainResult>,
    signal?: AbortSignal,
  );
  where<
    K extends EntityProperty<TEntity>,
    O extends QueryComparisonOperator<PropertyValue<TEntity, {}, K>>,
  >(
    property: K,
    operator: O,
    ...value: QueryComparisonValue<PropertyValue<TEntity, {}, K>, O> extends never
      ? []
      : [QueryComparisonValue<PropertyValue<TEntity, {}, K>, O>]
  ): MutationQueryBuilder<TEntity>;
  andWhere<
    K extends EntityProperty<TEntity>,
    O extends QueryComparisonOperator<PropertyValue<TEntity, {}, K>>,
  >(
    property: K,
    operator: O,
    ...value: QueryComparisonValue<PropertyValue<TEntity, {}, K>, O> extends never
      ? []
      : [QueryComparisonValue<PropertyValue<TEntity, {}, K>, O>]
  ): MutationQueryBuilder<TEntity>;
  orWhere<
    K extends EntityProperty<TEntity>,
    O extends QueryComparisonOperator<PropertyValue<TEntity, {}, K>>,
  >(
    property: K,
    operator: O,
    ...value: QueryComparisonValue<PropertyValue<TEntity, {}, K>, O> extends never
      ? []
      : [QueryComparisonValue<PropertyValue<TEntity, {}, K>, O>]
  ): MutationQueryBuilder<TEntity>;
  andWhereGroup(where: Where<TEntity>): MutationQueryBuilder<TEntity>;
  orWhereGroup(where: Where<TEntity>): MutationQueryBuilder<TEntity>;
  notWhere(where: Where<TEntity>): MutationQueryBuilder<TEntity>;
  setLock(
    mode: "pessimistic_write",
    options?: Omit<LockOptions, "mode">,
  ): MutationQueryBuilder<TEntity>;
  setOnLocked(onLocked: "wait" | "nowait" | "skip_locked"): MutationQueryBuilder<TEntity>;
  withSignal(signal: AbortSignal): MutationQueryBuilder<TEntity>;
  execute(options?: MutationOptions): Promise<RepositoryMutationResult<TEntity>>;
  explain(): Promise<MutationExplainResult>;
}
```

## OneToMany

Application API. [Declaration](../../packages/orm/src/decorators/relation.decorators.ts).

```ts
function OneToMany<TTarget extends object>(
  target: TargetFactory<TTarget>,
  inverse: Selector<TTarget>,
): PropertyDecorator;
```

## OneToOne

Application API. [Declaration](../../packages/orm/src/decorators/relation.decorators.ts).

```ts
function OneToOne<TTarget extends object>(
  target: TargetFactory<TTarget>,
  inverseOrOptions: Selector<TTarget> | OwningRelationOptions,
): PropertyDecorator;
```

## OrmClosedError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/errors/index.ts).

```ts
class OrmClosedError extends DuraxisOrmError {
  constructor();
}
```

## OrmNotInitializedError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/errors/index.ts).

```ts
class OrmNotInitializedError extends DuraxisOrmError {
  constructor();
}
```

## OrmTransactionManager

Engine/extension or supporting type. [Declaration](../../packages/orm/src/transactions/orm-transaction.ts).

```ts
class OrmTransactionManager implements TransactionContext {
  #repositories: Map<Function, unknown>;
  #active: boolean;
  #abort: () => void;
  get concurrency(): import("@duraxis/core").TransactionConcurrency;
  get transactionId(): string;
  get signal(): AbortSignal;
  constructor(database: DuraxisDatabase, transaction: Transaction, registry: MetadataRegistry);
  getRepository<TEntity extends object>(entity: EntityClass<TEntity>): Repository<TEntity>;
  close(): void;
}
```

## OwningRelationOptions

Engine/extension or supporting type. [Declaration](../../packages/orm/src/decorators/relation.decorators.ts).

```ts
export interface OwningRelationOptions {
  readonly foreignKey: string;
  readonly onDelete?: ReferentialAction;
}
```

## PrimaryColumn

Application API. [Declaration](../../packages/orm/src/decorators/primary-column.decorator.ts).

```ts
function PrimaryColumn(options: Omit<ColumnOptions, "primary">): PropertyDecorator;
```

## PrimaryGeneratedColumn

Application API. [Declaration](../../packages/orm/src/decorators/primary-column.decorator.ts).

```ts
function PrimaryGeneratedColumn(
  strategy: "uuid" | "uuidv7" | "increment",
  options?: Omit<ColumnOptions, "type" | "primary" | "generated" | "default">,
): PropertyDecorator;
```

## PropertyIndexOptions

Engine/extension or supporting type. [Declaration](../../packages/orm/src/decorators/index.decorator.ts).

```ts
export interface PropertyIndexOptions {
  readonly name?: string;
  readonly unique?: boolean;
}
```

## QueryBuilder

Application API. [Declaration](../../packages/orm/src/query/query-builder.ts).

```ts
class QueryBuilder<
  TEntity extends object,
  TAlias extends Aliases = {},
  TResult extends object = {},
> {
  constructor<TEntity extends object, TAlias extends Aliases = {}, TResult extends object = {}>(
    mapper: QueryMapper<TEntity>,
    executor: QueryBuilderExecutor<TEntity>,
    collection: string,
    state?: BuilderState,
    graph?: JoinGraph,
  );
  withJoinOptions(options: {
    readonly batchSize?: number;
    readonly cacheEntries?: number;
  }): QueryBuilder<TEntity, TAlias, TResult>;
  innerJoin<P extends RelationPath<TAlias>, A extends string>(
    path: P,
    alias: A extends keyof TAlias ? never : A,
  ): QueryBuilder<TEntity, TAlias & Record<A, RelationEntity<TAlias, P>>, TResult>;
  innerJoin<
    TTarget extends object,
    A extends string,
    P extends Extract<ScalarPath<TEntity, TAlias>, Qualified<TAlias>>,
  >(
    entity: EntityClass<TTarget>,
    alias: A extends keyof TAlias ? never : A,
    source: P,
    target: CompatibleTarget<TTarget, PropertyValue<TEntity, TAlias, P>>,
  ): QueryBuilder<TEntity, TAlias & Record<A, TTarget>, TResult>;
  innerJoin<TTarget extends object, A extends string>(
    entity: EntityClass<TTarget>,
    alias: A extends keyof TAlias ? never : A,
    keys: readonly ExplicitKeys<TEntity, TAlias, TTarget>[],
  ): QueryBuilder<TEntity, TAlias & Record<A, TTarget>, TResult>;
  innerJoin(
    path: string | EntityClass,
    alias: string,
    source?: string | readonly { readonly source: string; readonly target: string }[],
    target?: string,
  ): unknown;
  leftJoin<P extends RelationPath<TAlias>, A extends string>(
    path: P,
    alias: A extends keyof TAlias ? never : A,
  ): QueryBuilder<TEntity, TAlias & Record<A, RelationEntity<TAlias, P>>, TResult>;
  leftJoin<
    TTarget extends object,
    A extends string,
    P extends Extract<ScalarPath<TEntity, TAlias>, Qualified<TAlias>>,
  >(
    entity: EntityClass<TTarget>,
    alias: A extends keyof TAlias ? never : A,
    source: P,
    target: CompatibleTarget<TTarget, PropertyValue<TEntity, TAlias, P>>,
  ): QueryBuilder<TEntity, TAlias & Record<A, TTarget>, TResult>;
  leftJoin<TTarget extends object, A extends string>(
    entity: EntityClass<TTarget>,
    alias: A extends keyof TAlias ? never : A,
    keys: readonly ExplicitKeys<TEntity, TAlias, TTarget>[],
  ): QueryBuilder<TEntity, TAlias & Record<A, TTarget>, TResult>;
  leftJoin(
    path: string | EntityClass,
    alias: string,
    source?: string | readonly { readonly source: string; readonly target: string }[],
    target?: string,
  ): unknown;
  innerJoinAndSelect<P extends RelationPath<TAlias>, A extends string>(
    path: P,
    alias: A extends keyof TAlias ? never : A,
  ): QueryBuilder<TEntity, TAlias & Record<A, RelationEntity<TAlias, P>>, TResult>;
  innerJoinAndSelect(
    path: string | EntityClass,
    alias: string,
    source?: string,
    target?: string,
  ): unknown;
  leftJoinAndSelect<P extends RelationPath<TAlias>, A extends string>(
    path: P,
    alias: A extends keyof TAlias ? never : A,
  ): QueryBuilder<TEntity, TAlias & Record<A, RelationEntity<TAlias, P>>, TResult>;
  leftJoinAndSelect(
    path: string | EntityClass,
    alias: string,
    source?: string,
    target?: string,
  ): unknown;
  update(changes: WriteInput<TEntity>): MutationQueryBuilder<TEntity>;
  delete(): MutationQueryBuilder<TEntity>;
  where<
    K extends Property<TEntity, TAlias>,
    O extends QueryComparisonOperator<PropertyValue<TEntity, TAlias, K>>,
  >(
    property: K,
    operator: O,
    ...value: QueryComparisonValue<PropertyValue<TEntity, TAlias, K>, O> extends never
      ? []
      : [QueryComparisonValue<PropertyValue<TEntity, TAlias, K>, O>]
  ): QueryBuilder<TEntity, TAlias, TResult>;
  andWhere<
    K extends Property<TEntity, TAlias>,
    O extends QueryComparisonOperator<PropertyValue<TEntity, TAlias, K>>,
  >(
    property: K,
    operator: O,
    ...value: QueryComparisonValue<PropertyValue<TEntity, TAlias, K>, O> extends never
      ? []
      : [QueryComparisonValue<PropertyValue<TEntity, TAlias, K>, O>]
  ): QueryBuilder<TEntity, TAlias, TResult>;
  orWhere<
    K extends Property<TEntity, TAlias>,
    O extends QueryComparisonOperator<PropertyValue<TEntity, TAlias, K>>,
  >(
    property: K,
    operator: O,
    ...value: QueryComparisonValue<PropertyValue<TEntity, TAlias, K>, O> extends never
      ? []
      : [QueryComparisonValue<PropertyValue<TEntity, TAlias, K>, O>]
  ): QueryBuilder<TEntity, TAlias, TResult>;
  andWhereGroup(where: Where<TEntity>): QueryBuilder<TEntity, TAlias, TResult>;
  orWhereGroup(where: Where<TEntity>): QueryBuilder<TEntity, TAlias, TResult>;
  notWhere(where: Where<TEntity>): QueryBuilder<TEntity, TAlias, TResult>;
  orderBy<K extends ScalarPath<TEntity, TAlias> | (keyof TResult & string)>(
    property: K,
    direction: SortDirection,
  ): QueryBuilder<TEntity, TAlias, TResult>;
  decrypt(
    properties: true | readonly Property<TEntity, TAlias>[],
  ): QueryBuilder<TEntity, TAlias, TResult>;
  select<const S extends Record<string, ScalarPath<TEntity, TAlias>>>(
    properties: S,
  ): QueryBuilder<TEntity, TAlias, Selected<TEntity, TAlias, S>>;
  select(properties: readonly Property<TEntity, TAlias>[]): QueryBuilder<TEntity, TAlias, TResult>;
  select(
    properties: readonly Property<TEntity, TAlias>[] | Record<string, ScalarPath<TEntity, TAlias>>,
  ): unknown;
  addSelect<const S extends Record<string, ScalarPath<TEntity, TAlias>>>(
    properties: S & (Extract<keyof S, keyof TResult> extends never ? unknown : never),
  ): QueryBuilder<TEntity, TAlias, TResult & Selected<TEntity, TAlias, S>>;
  count<A extends string>(
    field: ScalarPath<TEntity, TAlias> | "*",
    alias: A extends keyof TResult ? never : A,
  ): QueryBuilder<TEntity, TAlias, TResult & Record<A, number>>;
  countDistinct<A extends string>(
    field: ScalarPath<TEntity, TAlias>,
    alias: A extends keyof TResult ? never : A,
  ): QueryBuilder<TEntity, TAlias, TResult & Record<A, number>>;
  sum<A extends string>(
    field: NumericPath<TEntity, TAlias>,
    alias: A extends keyof TResult ? never : A,
  ): QueryBuilder<TEntity, TAlias, TResult & Record<A, number | null>>;
  avg<A extends string>(
    field: NumericPath<TEntity, TAlias>,
    alias: A extends keyof TResult ? never : A,
  ): QueryBuilder<TEntity, TAlias, TResult & Record<A, number | null>>;
  min<P extends ScalarPath<TEntity, TAlias>, A extends string>(
    field: P,
    alias: A extends keyof TResult ? never : A,
  ): QueryBuilder<
    TEntity,
    TAlias,
    TResult & Record<A, Exclude<PropertyValue<TEntity, TAlias, P>, undefined> | null>
  >;
  max<P extends ScalarPath<TEntity, TAlias>, A extends string>(
    field: P,
    alias: A extends keyof TResult ? never : A,
  ): QueryBuilder<
    TEntity,
    TAlias,
    TResult & Record<A, Exclude<PropertyValue<TEntity, TAlias, P>, undefined> | null>
  >;
  groupBy(fields: readonly ScalarPath<TEntity, TAlias>[]): QueryBuilder<TEntity, TAlias, TResult>;
  addGroupBy(
    fields: readonly ScalarPath<TEntity, TAlias>[],
  ): QueryBuilder<TEntity, TAlias, TResult>;
  having<K extends keyof TResult & string, O extends QueryComparisonOperator<TResult[K]>>(
    field: K,
    operator: O,
    ...value: QueryComparisonValue<TResult[K], O> extends never
      ? []
      : [QueryComparisonValue<TResult[K], O>]
  ): QueryBuilder<TEntity, TAlias, TResult>;
  andHaving<K extends keyof TResult & string, O extends QueryComparisonOperator<TResult[K]>>(
    field: K,
    operator: O,
    ...value: QueryComparisonValue<TResult[K], O> extends never
      ? []
      : [QueryComparisonValue<TResult[K], O>]
  ): QueryBuilder<TEntity, TAlias, TResult>;
  orHaving<K extends keyof TResult & string, O extends QueryComparisonOperator<TResult[K]>>(
    field: K,
    operator: O,
    ...value: QueryComparisonValue<TResult[K], O> extends never
      ? []
      : [QueryComparisonValue<TResult[K], O>]
  ): QueryBuilder<TEntity, TAlias, TResult>;
  distinct(enabled?: boolean): QueryBuilder<TEntity, TAlias, TResult>;
  getRawMany(): Promise<readonly TResult[]>;
  getRawOne(): Promise<TResult | null>;
  streamRaw(): AsyncIterable<TResult>;
  limit(limit: number): QueryBuilder<TEntity, TAlias, TResult>;
  cursor(cursor: string): QueryBuilder<TEntity, TAlias, TResult>;
  setLock(
    mode: "pessimistic_write",
    options?: Omit<LockOptions, "mode">,
  ): QueryBuilder<TEntity, TAlias, TResult>;
  setOnLocked(onLocked: "wait" | "nowait" | "skip_locked"): QueryBuilder<TEntity, TAlias, TResult>;
  withSignal(signal: AbortSignal): QueryBuilder<TEntity, TAlias, TResult>;
  getMany(): Promise<readonly TEntity[]>;
  getOne(): Promise<TEntity | null>;
  getCount(): Promise<number>;
  getPage(): Promise<FindPage<TEntity>>;
  explain(): Promise<ExplainResult>;
  toLogicalQuery(): LogicalQuery;
}
```

## QueryComparisonOperator

Engine/extension or supporting type. [Declaration](../../packages/orm/src/query/where-operator.ts).

```ts
export type QueryComparisonOperator<T> =
  | (Present<T> extends Scalar ? "eq" | "ne" | "in" : never)
  | "isNull"
  | "isMissing"
  | (Present<T> extends Comparable ? "gt" | "gte" | "lt" | "lte" : never);
```

## QueryComparisonValue

Engine/extension or supporting type. [Declaration](../../packages/orm/src/query/where-operator.ts).

```ts
export type QueryComparisonValue<
  T,
  TOperator extends QueryComparisonOperator<T>,
> = TOperator extends "isNull" | "isMissing"
  ? never
  : TOperator extends "in"
    ? readonly (Present<T> | (null extends T ? null : never))[]
    : Present<T> | (null extends T ? null : never);
```

## RecordNotFoundError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/errors/index.ts).

```ts
class RecordNotFoundError extends DuraxisOrmError {}
```

## RecordSelector

Engine/extension or supporting type. [Declaration](../../packages/orm/src/repository/mutation.types.ts).

```ts
export type RecordSelector<TEntity extends object> =
  | {
      readonly id: PrimaryKeyValue;
      readonly where?: never;
    }
  | {
      readonly where: Where<TEntity>;
      readonly id?: never;
    };
```

## RelationKind

Engine/extension or supporting type. [Declaration](../../packages/orm/src/metadata/entity-metadata.ts).

```ts
export type RelationKind = "many-to-one" | "one-to-many" | "one-to-one" | "many-to-many";
```

## RelationMetadata

Engine/extension or supporting type. [Declaration](../../packages/orm/src/metadata/entity-metadata.ts).

```ts
export interface RelationMetadata<TEntity extends object = object> {
  readonly kind: RelationKind;
  readonly property: EntityProperty<TEntity>;
  readonly target: EntityClass;
  readonly targetCollection: string;
  readonly inverseProperty?: string;
  readonly owner: boolean;
  readonly foreignKeyProperty?: string;
  readonly foreignKeyField?: string;
  readonly required: boolean;
  readonly nullable: boolean;
  readonly onDelete: "RESTRICT" | "CASCADE" | "SET_NULL";
  readonly joinTable?: JoinTableMetadata;
}
```

## RelationOperations

Engine/extension or supporting type. [Declaration](../../packages/orm/src/relations/relation-operations.ts).

```ts
class RelationOperations<TEntity extends object = Record<string, unknown>> {
  constructor<TEntity extends object = Record<string, unknown>>(
    metadata: EntityMetadata<TEntity>,
    relation: RelationMetadata<TEntity>,
    write: (action: (transaction: Transaction) => Promise<void>) => Promise<void>,
  );
  add(sourceId: PrimaryKeyValue, targetId: PrimaryKeyValue): Promise<void>;
  remove(sourceId: PrimaryKeyValue, targetId: PrimaryKeyValue): Promise<boolean>;
}
```

## Relations

Engine/extension or supporting type. [Declaration](../../packages/orm/src/query/find-options.ts).

```ts
export type Relations<TEntity extends object> = {
  readonly [K in keyof TEntity]?: RelatedObject<TEntity[K]> extends never
    ? never
    : true | Relations<RelatedObject<TEntity[K]>>;
};
```

## Repository

Application API. [Declaration](../../packages/orm/src/repository/repository.ts).

```ts
class Repository<TEntity extends object> {
  #entityMapper: EntityMapper<TEntity>;
  #queryMapper: QueryMapper<TEntity>;
  constructor<TEntity extends object>(
    metadata: EntityMetadata<TEntity>,
    runtime: RepositoryRuntime,
  );
  create(data: Partial<TEntity>): TEntity;
  insert(entity: WriteInput<TEntity>): Promise<TEntity>;
  save(entity: WriteInput<TEntity>): Promise<TEntity>;
  upsert(entity: WriteInput<TEntity>): Promise<TEntity>;
  update(
    id: PrimaryKeyValue,
    changes: WriteInput<TEntity>,
    options?: MutationOptions,
  ): Promise<RepositoryMutationResult<TEntity>>;
  updateById(
    id: PrimaryKeyValue,
    changes: WriteInput<TEntity>,
    options?: MutationOptions,
  ): Promise<RepositoryMutationResult<TEntity>>;
  updateOne(
    where: Where<TEntity>,
    changes: WriteInput<TEntity>,
    options?: MutationOptions,
  ): Promise<RepositoryMutationResult<TEntity>>;
  updateMany(
    where: Where<TEntity>,
    changes: WriteInput<TEntity>,
    options?: MutationOptions,
  ): Promise<RepositoryMutationResult<TEntity>>;
  deleteOne(
    where: Where<TEntity>,
    options?: MutationOptions,
  ): Promise<RepositoryMutationResult<TEntity>>;
  deleteMany(
    where: Where<TEntity>,
    options?: MutationOptions,
  ): Promise<RepositoryMutationResult<TEntity>>;
  updateByIds(
    ids: BatchInput<PrimaryKeyValue>,
    changes: WriteInput<TEntity>,
    options?: BatchMutationOptions,
  ): Promise<RepositoryMutationResult<TEntity>>;
  deleteByIds(
    ids: BatchInput<PrimaryKeyValue>,
    options?: BatchMutationOptions,
  ): Promise<RepositoryMutationResult<TEntity>>;
  updateBatch(
    operations: BatchInput<BatchUpdate<TEntity>>,
    options?: BatchMutationOptions,
  ): Promise<RepositoryMutationResult<TEntity>>;
  deleteBatch(
    operations: BatchInput<BatchDelete<TEntity>>,
    options?: BatchMutationOptions,
  ): Promise<RepositoryMutationResult<TEntity>>;
  delete(
    id: PrimaryKeyValue,
    options?: MutationOptions,
  ): Promise<RepositoryMutationResult<TEntity>>;
  findById(
    id: PrimaryKeyValue,
    options?: Pick<FindOptions<TEntity>, "relations" | "signal" | "lock" | "decrypt">,
  ): Promise<TEntity | null>;
  findOne(options?: FindOptions<TEntity>): Promise<TEntity | null>;
  find(options?: FindOptions<TEntity>): Promise<readonly TEntity[]>;
  findPage(options: FindOptions<TEntity>): Promise<FindPage<TEntity>>;
  exists(options?: FindOptions<TEntity>): Promise<boolean>;
  count(options?: Pick<FindOptions<TEntity>, "where" | "signal">): Promise<number>;
  createQueryBuilder<A extends string = "root">(
    alias?: A,
  ): QueryBuilder<TEntity, Record<A, TEntity>>;
  relations<K extends Extract<keyof TEntity, string>>(property: K): RelationOperations<TEntity>;
}
```

## RepositoryMutationResult

Engine/extension or supporting type. [Declaration](../../packages/orm/src/repository/mutation.types.ts).

```ts
export type RepositoryMutationResult<TEntity extends object> = Omit<MutationResult, "entities"> & {
  readonly entities?: readonly TEntity[];
};
```

## SchemaManager

Engine/extension or supporting type. [Declaration](../../packages/orm/src/schema/schema-manager.ts).

```ts
class SchemaManager {
  constructor(database: DuraxisDatabase, registry: MetadataRegistry, mode: SchemaMode);
  initialize(): Promise<void>;
}
```

## SchemaMode

Engine/extension or supporting type. [Declaration](../../packages/orm/src/schema/schema-manager.ts).

```ts
export type SchemaMode = "validate" | "validate-managed" | "create";
```

## SchemaViolationError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/errors/index.ts).

```ts
class SchemaViolationError extends DuraxisOrmError {}
```

## SortDirection

Engine/extension or supporting type. [Declaration](../../packages/orm/src/query/find-options.ts).

```ts
export type SortDirection = "ASC" | "DESC";
```

## TransactionConflictError

Engine/extension or supporting type. [Declaration](../../packages/core/src/errors/transaction-conflict.error.ts).

```ts
class TransactionConflictError extends Error {
  message: string;
  constructor(message?: string);
}
```

## TransactionContext

Engine/extension or supporting type. [Declaration](../../packages/orm/src/transactions/transaction-context.ts).

```ts
export interface TransactionContext {
  readonly transactionId?: string;
  readonly concurrency?: TransactionConcurrency;
  readonly signal?: AbortSignal;
  getRepository<TEntity extends object>(entity: EntityClass<TEntity>): Repository<TEntity>;
}
```

## TransactionManagerClosedError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/errors/index.ts).

```ts
class TransactionManagerClosedError extends DuraxisOrmError {
  constructor();
}
```

## UniqueIndexViolationOrmError

Engine/extension or supporting type. [Declaration](../../packages/orm/src/errors/index.ts).

```ts
class UniqueIndexViolationOrmError extends DuraxisOrmError {
  constructor(message: string, cause: unknown);
}
```

## UpdateDateColumn

Application API. [Declaration](../../packages/orm/src/decorators/primary-column.decorator.ts).

```ts
function UpdateDateColumn(
  options?: Omit<ColumnOptions, "type" | "default" | "generated" | "onUpdate" | "primary"> & {
    readonly primary?: false;
  },
): PropertyDecorator;
```

## UpdateResult

Engine/extension or supporting type. [Declaration](../../packages/orm/src/repository/mutation.types.ts).

```ts
export type UpdateResult<TEntity extends object = object> = RepositoryMutationResult<TEntity>;
```

## ValueTransformer

Engine/extension or supporting type. [Declaration](../../packages/orm/src/mapping/value-transformer.ts).

```ts
class ValueTransformer {
  toDocument<TEntity extends object>(column: ColumnMetadata<TEntity>, value: unknown): unknown;
  fromDocument<TEntity extends object>(column: ColumnMetadata<TEntity>, value: unknown): unknown;
}
```

## Where

Engine/extension or supporting type. [Declaration](../../packages/orm/src/query/where-operator.ts).

```ts
export type Where<TEntity extends object> = Partial<{
  readonly [K in EntityProperty<TEntity>]: WhereValue<TEntity[K]>;
}> & {
  readonly AND?: readonly Where<TEntity>[];
  readonly OR?: readonly Where<TEntity>[];
  readonly NOT?: Where<TEntity>;
};
```

## WhereOperator

Engine/extension or supporting type. [Declaration](../../packages/orm/src/query/where-operator.ts).

```ts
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
```

## WhereValue

Engine/extension or supporting type. [Declaration](../../packages/orm/src/query/where-operator.ts).

```ts
export type WhereValue<T> =
  | (Present<T> extends Scalar ? Present<T> | (null extends T ? null : never) : never)
  | WhereOperator<T>;
```

## WriteInput

Engine/extension or supporting type. [Declaration](../../packages/orm/src/metadata/entity-metadata.ts).

```ts
export type WriteInput<TEntity> = Partial<
  Pick<
    TEntity,
    {
      [K in keyof TEntity]-?: TEntity[K] extends Function ? never : K;
    }[keyof TEntity]
  >
>;
```
