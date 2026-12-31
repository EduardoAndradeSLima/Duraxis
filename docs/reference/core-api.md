<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# @duraxis/core API reference

Generated from public exports at the documentation baseline. Application entry points are marked separately from engine/extension types. Signatures retain options and return types; follow linked adoption and lifecycle guidance before using low-level exports. Receive Transaction from a database callback rather than constructing it manually; QueryContext, planners, mappers and ownership internals are extension surfaces. Native getters are shown as accessors and static factories remain static.

## AccessCandidate

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/access-path-enumerator.ts).

```ts
export interface AccessCandidate {
  readonly access: PhysicalAccess;
  readonly rulePriority: number;
  readonly constrainedFields: number;
  readonly reason: string;
}
```

## AccessPath

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/query.ts).

```ts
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
  | {
      readonly type: "primary-lookup";
      readonly collection: string;
      readonly id: PrimaryKeyValue;
    }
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
```

## AccessPathEnumerator

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/access-path-enumerator.ts).

```ts
class AccessPathEnumerator {
  constructor(analyzer?: PredicateAnalyzer);
  enumerate(
    query: LogicalQuery,
    schema: CollectionDefinition,
    predicate?: QueryPredicate | undefined,
  ): readonly AccessCandidate[];
}
```

## AccessPolicy

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/query.ts).

```ts
export type AccessPolicy = "allow-scan" | "require-index";
```

## AggregateFunction

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/relational.ts).

```ts
export type AggregateFunction = "count" | "countDistinct" | "sum" | "avg" | "min" | "max";
```

## AggregateQuery

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/relational.ts).

```ts
export interface AggregateQuery extends LogicalQuery {
  readonly relational: RelationalSelection;
}
```

## AnalyzeOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/statistics/statistics.types.ts).

```ts
export interface AnalyzeOptions {
  readonly persist?: boolean;
  readonly mode?: "full" | "sample";
  readonly maxDurationMs?: number;
  readonly maxStorageRequests?: number;
  readonly maxWorkingBytes?: number;
  readonly seed?: number;
  readonly maxRecords?: number;
  readonly maxBytes?: number;
  readonly maxDistinctValues?: number;
  readonly signal?: AbortSignal;
}
```

## BatchDelete

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation.types.ts).

```ts
export type BatchDelete = RecordSelector;
```

## BatchedIndexJoin

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/batched-index-join.ts).

```ts
class BatchedIndexJoin implements QueryOperator {
  name: "BatchedIndexJoin";
  ordering: any;
  constructor(input: QueryOperator, rootCollection: string, rootAlias: string, join: PhysicalJoin);
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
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

## BatchOperation

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/bptree/bptree-node.ts).

```ts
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
```

## BatchUpdate

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation.types.ts).

```ts
export type BatchUpdate = RecordSelector & {
  readonly changes: DocumentRecord;
};
```

## BPlusTree

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/bptree/bptree.ts).

```ts
class BPlusTree {
  constructor(nodes: BPlusTreeNodeIO, options?: BPlusTreeOptions);
  get(root: NodeId | null, key: Uint8Array, metrics?: ScanMetrics): Promise<Uint8Array | null>;
  sampleLeaf(
    root: NodeId | null,
    lower: Uint8Array,
    upper: Uint8Array | undefined,
    random: () => number,
    options?: Pick<ScanOptions, "signal" | "metrics">,
  ): Promise<{ entries: readonly IndexEntry[]; probability: number }>;
  scanMany(
    root: NodeId | null,
    ranges: readonly Pick<ScanOptions, "gte" | "lt" | "lte">[],
    options?: Pick<ScanOptions, "signal" | "metrics">,
  ): AsyncIterable<IndexEntry>;
  put(root: NodeId | null, key: Uint8Array, value: Uint8Array): Promise<NodeId>;
  delete(root: NodeId | null, key: Uint8Array): Promise<NodeId | null>;
  batch(root: NodeId | null, operations: readonly BatchOperation[]): Promise<NodeId | null>;
  scan(root: NodeId | null, options?: ScanOptions): AsyncIterable<IndexEntry>;
}
```

## BPlusTreeNodeCache

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/bptree/bptree-node-cache.ts).

```ts
class BPlusTreeNodeCache implements BPlusTreeNodeIO {
  constructor(
    source: BPlusTreeNodeIO,
    capacity?: number,
    maxBytes?: number,
    resources?: ResourceScope,
  );
  read(ref: NodeId, options?: StorageReadOptions): Promise<BPlusTreeNode>;
  write(node: BPlusTreeNode): Promise<NodeId>;
  clear(): void;
  dispose(): void;
  getMetrics(): { readonly hits: number; readonly misses: number; readonly bytes: number };
}
```

## BPlusTreeNodeIO

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/bptree/bptree-node.ts).

```ts
export interface BPlusTreeNodeIO {
  /** @internal */
  hasCached?(ref: NodeId): boolean;
  /** @internal */
  readCost?(node: BPlusTreeNode):
    | {
        readonly requests: number;
        readonly bytes: number;
      }
    | undefined;
  /** @internal */
  stagedReference?(policy: BPlusTreeOptions): NodeId | undefined;
  /** @internal */
  writeWithPolicy?(node: BPlusTreeNode, policy: BPlusTreeOptions): Promise<NodeId>;
  readonly resources?: ResourceScope;
  read(ref: NodeId, options?: StorageReadOptions): Promise<BPlusTreeNode>;
  write(node: BPlusTreeNode): Promise<NodeId>;
}
```

## BPlusTreeNodeStore

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/bptree/bptree-node-store.ts).

```ts
class BPlusTreeNodeStore implements BPlusTreeNodeIO {
  constructor(storage: StorageDriver, keys: StorageKeyManager);
  get nodePrefix(): string;
  validateReference(ref: NodeId): void;
  read(ref: NodeId, options?: StorageReadOptions): Promise<BPlusTreeNode>;
  write(node: BPlusTreeNode): Promise<NodeId>;
}
```

## BPlusTreeOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/bptree/bptree-node.ts).

```ts
export interface BPlusTreeOptions {
  /** @internal */ readonly leafBytes?: number;
  /** @internal */ readonly internalBytes?: number;
  /** @internal */ readonly targetOccupancy?: number;
  readonly maxKeys?: number;
  readonly maxNodeBytes?: number;
}
```

## BPlusTreeValidationResult

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/bptree/bptree-validator.ts).

```ts
export interface BPlusTreeValidationResult {
  readonly valid: boolean;
  readonly height: number;
  readonly nodeCount: number;
  readonly leafCount: number;
  readonly entryCount: number;
  readonly errors: readonly string[];
}
```

## BPlusTreeValidator

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/bptree/bptree-validator.ts).

```ts
class BPlusTreeValidator {
  constructor(nodes: BPlusTreeNodeIO, maxKeys?: number, maxNodeBytes?: number);
  validate(
    root: NodeId | null,
    options?: TraversalOptions,
    resources?: ResourceScope | undefined,
  ): Promise<BPlusTreeValidationResult>;
  reachableNodes(root: NodeId | null, options?: TraversalOptions): Promise<ReadonlySet<NodeId>>;
}
```

## BuiltInCodecName

Engine/extension or supporting type. [Declaration](../../packages/core/src/physical/configuration-model.ts).

```ts
export type BuiltInCodecName = "json" | "segmented" | "binary";
```

## CandidateDiagnostic

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/cost-based-planner.ts).

```ts
export interface CandidateDiagnostic {
  readonly id: string;
  readonly access: PhysicalAccess["type"];
  readonly index?: string;
  readonly cost?: PlanCost;
  readonly rejected?: string;
}
```

## captureDocumentInput

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/generated-value.ts).

```ts
function captureDocumentInput(
  input: Readonly<Record<string, unknown>>,
  resources: ResourceScope,
  limits: Readonly<ResourceLimits>,
): { document: Record<string, unknown>; release(): void };
```

## cloneDefaultValue

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/generated-value.ts).

```ts
function cloneDefaultValue(value: DefaultValue): DefaultValue;
```

## cloneGenerationRule

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/generated-value.ts).

```ts
function cloneGenerationRule<T extends Partial<GenerationRule>>(rule: T): T;
```

## CollectionDefinition

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
export interface CollectionDefinition {
  readonly name: string;
  readonly fields?: Readonly<Record<string, FieldDefinition>>;
  readonly allowAdditionalFields?: boolean;
  readonly indexes: readonly SecondaryIndexDefinition[];
  readonly foreignKeys?: readonly ForeignKeyDefinition[];
}
```

## CollectionRow

Engine/extension or supporting type. [Declaration](../../packages/core/src/database/duraxis-database.ts).

```ts
export interface CollectionRow {
  readonly id: PrimaryKeyValue;
  readonly document: DocumentRecord;
}
```

## CollectionScan

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class CollectionScan implements QueryOperator {
  name: "CollectionScan";
  constructor(collection: string, direction?: "ASC" | "DESC");
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## CollectionStatistics

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/statistics/statistics.types.ts).

```ts
export interface CollectionStatistics {
  readonly samplingStopped?: string;
  readonly analyzedGeneration?: string;
  readonly distributionRecordCount?: number;
  readonly recordCountLowerBound?: number;
  readonly recordCountUpperBound?: number;
  readonly analyzedAt?: number;
  readonly recordCountExact?: boolean;
  readonly mutationCount?: number;
  readonly revision?: number;
  readonly collection: string;
  readonly schemaSignature: string;
  readonly generation: string;
  readonly recordCount: number;
  readonly totalRecordBytes: number;
  readonly averageRecordBytes: number;
  readonly sampleSize: number;
  readonly confidence: number;
  readonly fields: readonly FieldStatistics[];
  readonly indexes: readonly IndexStatistics[];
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

## CommitStatus

Engine/extension or supporting type. [Declaration](../../packages/core/src/recovery/recovery-manager.ts).

```ts
export type CommitStatus = "committed" | "not_committed" | "unknown";
```

## compareBytes

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/index-key.ts).

```ts
function compareBytes(a: Uint8Array, b: Uint8Array): number;
```

## compareIndexScalars

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/index-key.ts).

```ts
function compareIndexScalars(a: IndexScalar, b: IndexScalar): number;
```

## compareRows

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/predicate.ts).

```ts
function compareRows(
  schema: CollectionDefinition,
  orders: readonly QueryOrder[],
  a: QueryRow,
  b: QueryRow,
): number;
```

## ComparisonOperator

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/query.ts).

```ts
export type ComparisonOperator = "eq" | "ne" | "gt" | "gte" | "lt" | "lte";
```

## compositePrefixBounds

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/index-key.ts).

```ts
function compositePrefixBounds(
  values: readonly IndexScalar[],
  orders?: readonly IndexOrder[],
): EncodedIndexBounds;
```

## ConcurrencyMetrics

Engine/extension or supporting type. [Declaration](../../packages/core/src/concurrency/record-lock-manager.ts).

```ts
export interface ConcurrencyMetrics {
  activeLocks: number;
  acquiredLocks: number;
  releasedLocks: number;
  contendedLocks: number;
  lockWaitMs: number;
  lockHoldMs: number;
  lockTimeouts: number;
  activeLeases: number;
  leaseRenewals: number;
  leaseRevocations: number;
  fencingRejections: number;
  deadlockPreventions: number;
  controlCasConflicts: number;
  recordConflicts: number;
  predicateConflicts: number;
  rebaseAttempts: number;
  successfulRebases: number;
  snapshotAdvancements: number;
  rejectedSnapshotAdvancements: number;
  unknownControlOutcomes: number;
  unknownCommitOutcomes: number;
}
```

## ConfigEntity

Engine/extension or supporting type. [Declaration](../../packages/core/src/config.ts).

```ts
export type ConfigEntity = new (...args: never[]) => object;
```

## ConfigurationMaturity

Engine/extension or supporting type. [Declaration](../../packages/core/src/physical/configuration-model.ts).

```ts
export type ConfigurationMaturity = "stable" | "experimental" | "unsupported";
```

## CostBasedPlanner

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/cost-based-planner.ts).

```ts
class CostBasedPlanner implements QueryPlanner {
  plan(query: LogicalQuery, context: PlanningContext): PhysicalPlan;
}
```

## createDatabase

Application API. [Declaration](../../packages/core/src/config.ts).

```ts
function createDatabase(config: DuraxisConfiguration, name?: string): Promise<DuraxisDatabase>;
```

## CursorKeyring

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/cursor.ts).

```ts
export interface CursorKeyring {
  readonly activeKeyId: string;
  readonly keys: Readonly<Record<string, Uint8Array>>;
  readonly ttlMs?: number;
}
```

## DeadlockPreventionError

Engine/extension or supporting type. [Declaration](../../packages/core/src/concurrency/record-lock-manager.ts).

```ts
class DeadlockPreventionError extends Error {}
```

## decodeDocument

Engine/extension or supporting type. [Declaration](../../packages/core/src/physical/codecs/json/json-codec.ts).

```ts
function decodeDocument(bytes: Uint8Array, maxBytes?: number): DocumentRecord;
```

## decodePrimaryIdentity

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/primary-key.ts).

```ts
function decodePrimaryIdentity(encoded: string): PrimaryKeyValue;
```

## decodeQueryCursor

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/cursor.ts).

```ts
function decodeQueryCursor(
  cursor: string,
  generation: string,
  schema: CollectionDefinition,
  query: LogicalQuery,
  keys: CursorKeyring,
  namespace?: string,
): { readonly values: readonly (IndexScalar | undefined)[]; readonly id: PrimaryKeyValue };
```

## DEFAULT_RESOURCE_LIMITS

Engine/extension or supporting type. [Declaration](../../packages/core/src/resources/resource-manager.ts).

```ts
const DEFAULT_RESOURCE_LIMITS: Readonly<ResourceLimits>;
```

## DefaultExpression

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/generated-value.ts).

```ts
export type DefaultExpression =
  | {
      readonly kind: "now";
    }
  | {
      readonly kind: "uuid";
      readonly version: 4 | 7;
    };
```

## DefaultValue

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/generated-value.ts).

```ts
export type DefaultValue = JsonDefaultValue | DefaultExpression;
```

## defineDuraxisConfig

Application API. [Declaration](../../packages/core/src/config.ts).

```ts
function defineDuraxisConfig<const T extends DuraxisConfiguration>(config: T): T;
```

## DeleteResult

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation.types.ts).

```ts
export type DeleteResult = MutationResult;
```

## Difference

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class Difference extends SetOperator {
  name: "Difference";
  constructor(universe: QueryOperator, excluded: QueryOperator, maxSetEntries?: number);
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## DocumentRecord

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
export type DocumentRecord = Record<string, unknown>;
```

## DocumentWriteResult

Engine/extension or supporting type. [Declaration](../../packages/core/src/transactions/transaction.ts).

```ts
export interface DocumentWriteResult {
  readonly id: PrimaryKeyValue;
  readonly document: DocumentRecord;
}
```

## DuplicateMutationTargetError

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation.types.ts).

```ts
class DuplicateMutationTargetError extends Error {
  constructor();
}
```

## DuraxisConfiguration

Engine/extension or supporting type. [Declaration](../../packages/core/src/config.ts).

```ts
export type DuraxisConfiguration = DuraxisConnectionOptions | DuraxisConnectionsOptions;
```

## DuraxisConnectionOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/config.ts).

```ts
export interface DuraxisConnectionOptions {
  readonly name?: string;
  readonly driver:
    StorageDriver | ((context: DuraxisDriverContext) => StorageDriver | Promise<StorageDriver>);
  readonly location?: string | URL;
  readonly baseDirectory?: string;
  readonly database?: Omit<DuraxisDatabaseOptions, "storage">;
  readonly cursorKeyEnv?: string;
  readonly closeStorage?: boolean;
  readonly entities?:
    readonly ConfigEntity[] | (() => readonly ConfigEntity[] | Promise<readonly ConfigEntity[]>);
  readonly autoLoadEntities?: boolean | EntityDiscoveryOptions;
  readonly schema?: {
    readonly mode: "create" | "validate" | "validate-managed";
  };
  readonly migrations?:
    | boolean
    | {
        readonly directory?: string;
        readonly snapshots?: string;
        readonly format?: "ts" | "js" | "mts" | "mjs";
      };
}
```

## DuraxisConnectionsOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/config.ts).

```ts
export interface DuraxisConnectionsOptions {
  readonly defaultConnection?: string;
  readonly connections: Readonly<Record<string, DuraxisConnectionOptions>>;
}
```

## DuraxisDatabase

Application API. [Declaration](../../packages/core/src/database/duraxis-database.ts).

```ts
class DuraxisDatabase {
  #fieldEncryption: FieldEncryption;
  resourceLimits: Readonly<ResourceLimits>;
  resources: ResourceScope;
  constructor(options: DuraxisDatabaseOptions);
  get namespace(): string;
  explainConfiguration(): EffectivePhysicalConfiguration;
  static forTenant(
    options: Omit<DuraxisDatabaseOptions, "namespace" | "accessScope"> & {
      readonly tenant: string;
      readonly currentTenant: () => string | undefined;
    },
  ): DuraxisDatabase;
  transaction<T>(
    callback: (tx: Transaction) => Promise<T> | T,
    options?: LockOptions & { concurrency?: TransactionConcurrency },
  ): Promise<T>;
  resolveCommitOutcome(id: string): Promise<"COMMITTED" | "NOT_COMMITTED" | "UNKNOWN">;
  transactionOnce<T>(
    operationId: string,
    callback: (tx: Transaction) => Promise<T> | T,
  ): Promise<{ readonly applied: boolean; readonly transactionId: string; readonly result?: T }>;
  snapshot<T>(callback: (reader: SnapshotReader) => Promise<T> | T): Promise<T>;
  defineCollection(schema: CollectionDefinition): Promise<void>;
  defineCollections(schemas: readonly CollectionDefinition[]): Promise<void>;
  getCollectionDefinitions(): Promise<readonly CollectionDefinition[]>;
  addIndex(collection: string, index: SecondaryIndexDefinition): Promise<void>;
  removeIndex(collection: string, indexName: string): Promise<void>;
  query(query: LogicalQuery, options?: QueryExecutorOptions): AsyncIterable<QueryRow>;
  query(
    query: LogicalQuery,
    source: QueryOperator,
    options?: QueryExecutorOptions,
  ): AsyncIterable<QueryRow>;
  query(
    query: LogicalQuery,
    sourceOrOptions?: QueryOperator | QueryExecutorOptions,
    explicitOptions?: QueryExecutorOptions,
  ): AsyncIterable<QueryRow>;
  aggregate(query: AggregateQuery, options?: QueryExecutorOptions): AsyncIterable<RelationalRow>;
  aggregateAll(
    query: AggregateQuery,
    options?: QueryExecutorOptions,
  ): Promise<readonly RelationalRow[]>;
  queryPage(query: LogicalQuery, options?: QueryExecutorOptions): Promise<QueryPage>;
  queryPage(
    query: LogicalQuery,
    source: QueryOperator,
    options?: QueryExecutorOptions,
  ): Promise<QueryPage>;
  queryPage(
    query: LogicalQuery,
    sourceOrOptions?: QueryOperator | QueryExecutorOptions,
    explicitOptions?: QueryExecutorOptions,
  ): Promise<QueryPage>;
  queryAll(query: LogicalQuery, options?: QueryExecutorOptions): Promise<readonly QueryRow[]>;
  createMaterializationBudget<T>(limits?: Readonly<ResourceLimits>): {
    add(value: T): void;
    close(): void;
  };
  explain(query: LogicalQuery): Promise<ExplainResult>;
  setQueryStatistics(statistics: CollectionStatistics): void;
  convertRecords(
    collection: string,
    options?: {
      readonly after?: PrimaryKeyValue;
      readonly maxRecords?: number;
      readonly maxBytes?: number;
      readonly maxWorkingBytes?: number;
      readonly minimumSamples?: number;
      readonly minimumImprovement?: number;
      readonly signal?: AbortSignal;
    },
  ): Promise<{
    readonly converted: number;
    readonly bytes: number;
    readonly continuation: PrimaryKeyValue | null;
  }>;
  migratePhysicalStorage(
    destination: DuraxisDatabase,
    options: {
      readonly authorize: true;
      readonly maxRecords?: number;
      readonly maxBytes?: number;
      readonly signal?: AbortSignal;
      readonly cutover?: boolean;
    },
  ): Promise<{
    readonly phase: string;
    readonly records: number;
    readonly sourceGeneration: string;
    readonly destinationGeneration: string;
  }>;
  reorganizePhysicalRecords(
    collection: string,
    options: {
      readonly authorize: true;
      readonly policy?: "compact" | "grouped" | "selective";
      readonly projectedFields?: readonly string[];
      readonly expectedReads: number;
      readonly horizonMonths?: number;
      readonly after?: PrimaryKeyValue;
      readonly maxRecords?: number;
      readonly maxBytes?: number;
      readonly maxWorkingBytes?: number;
      readonly minimumSamples?: number;
      readonly minimumImprovement?: number;
      readonly signal?: AbortSignal;
    },
  ): Promise<{
    readonly converted: number;
    readonly policy: "compact" | "grouped" | "selective";
    readonly currentPolicy: "compact" | "grouped" | "selective";
    readonly continuation: PrimaryKeyValue | null;
    readonly reason: string;
    readonly confidence: number;
    readonly expectedBenefit: number;
    readonly observedWrites: number;
    readonly observedWriteBytes: number;
    readonly observedCodecMs: number;
    readonly candidates: readonly {
      readonly policy: "compact" | "grouped" | "selective";
      readonly estimatedReadCost: number;
      readonly estimatedRewriteCost: number;
      readonly estimatedCodecMs: number;
    }[];
  }>;
  reorganizePhysicalIndex(options: {
    readonly authorize: true;
    readonly index: string;
    readonly targetPageBytes?: number;
    readonly maxEntries?: number;
    readonly maxBytes?: number;
    readonly maxWorkingBytes?: number;
    readonly horizonOperations?: number;
    readonly horizonMonths?: number;
    readonly signal?: AbortSignal;
  }): Promise<{ changed: boolean; reason: string; entries: number }>;
  analyze(collection: string, options?: AnalyzeOptions): Promise<CollectionStatistics>;
  getOptimizerMaintenanceStatus(): Readonly<{
    queuedCollections: number;
    analyzingCollections: number;
    persistencePending: boolean;
    lastFailure: string;
    physical: Readonly<{
      mode: string;
      queuedTasks: number;
      state: "disabled" | "idle" | "queued" | "running" | "paused";
      activeTask: string | null;
      completedBatches: number;
      lastBatchAt: number | null;
      lastDecision: unknown;
      lastFailure: string | null;
    }>;
  }>;
  getPhysicalMaintenanceStatus(): Readonly<{
    mode: string;
    queuedTasks: number;
    state: "disabled" | "idle" | "queued" | "running" | "paused";
    activeTask: string | null;
    completedBatches: number;
    lastBatchAt: number | null;
    lastDecision: unknown;
    lastFailure: string | null;
  }>;
  pausePhysicalMaintenance(): void;
  resumePhysicalMaintenance(): void;
  cancelPhysicalMaintenance(): void;
  executePlan(
    query: AggregateQuery,
    plan: PhysicalPlan,
    options?: QueryExecutorOptions,
  ): AsyncIterable<RelationalRow>;
  executePlan(
    query: LogicalQuery,
    plan: PhysicalPlan,
    options?: QueryExecutorOptions,
  ): AsyncIterable<QueryRow>;
  executePlan(
    query: LogicalQuery,
    plan: PhysicalPlan,
    options?: QueryExecutorOptions,
  ): AsyncIterable<QueryRow | RelationalRow>;
  getDocument(collection: string, id: PrimaryKeyValue): Promise<DocumentRecord | null>;
  findByIndex(
    collection: string,
    indexName: string,
    value: IndexScalar | readonly IndexScalar[],
    limit?: number,
  ): Promise<CollectionRow[]>;
  scanCollection(collection: string, limit?: number): Promise<CollectionRow[]>;
  cleanupOwnership(
    options?: Parameters<RecordLockManager["cleanup"]>[0],
  ): Promise<{
    removedLocks: number;
    removedLeases: number;
    nextLock?: string;
    nextLease?: string;
  }>;
  getCommitStatus(
    transactionId: string,
    options?: TraversalOptions,
  ): Promise<import("packages/core/src/recovery/recovery-manager").CommitStatus>;
  verifyHistory(options?: TraversalOptions): Promise<number>;
  verifyHistoryPage(options?: HistoryPageOptions): Promise<HistoryPage>;
  checkpointHistory(): Promise<string>;
  rotateEncryptionKey(
    keyId: string,
    options?: EncryptionKeyInspectionOptions,
  ): Promise<EncryptionKeyRotationResult>;
  inspectEncryptionKeyReferences(
    keyId: string,
    options?: EncryptionKeyInspectionOptions,
  ): Promise<EncryptionKeyReferenceReport>;
  verifyIntegrity(
    options?: TraversalOptions,
  ): Promise<{ objects: number; nodes: number; indexes: number; commits: number }>;
  collectGarbage(
    storage: StorageDriver,
    options?: GarbageCollectionOptions,
  ): Promise<GarbageCollectionReport>;
  getMetrics(): DuraxisMetrics;
  close(options?: { readonly closeStorage?: boolean; readonly timeoutMs?: number }): Promise<void>;
}
```

## DuraxisDatabaseOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/database/duraxis-database.ts).

```ts
export interface DuraxisDatabaseOptions {
  /** @experimental Named 32-byte keys for randomized field encryption. */
  readonly encryption?: {
    readonly keys: Readonly<Record<string, Uint8Array>>;
    /** Default key for new or changed values without a field keyId. Defaults to the first key. */
    readonly activeKeyId?: string;
  };
  readonly physicalStorage?: import("../physical/physical-storage-options.js").PhysicalStorageOptions;
  readonly physicalCodec?: import("../physical/composition/physical-codec-selection.js").PhysicalCodecSelection;
  /** Explicitly admits segmented records; existing JSON records remain readable. */
  readonly recordFormat?: "json" | "segmented";
  readonly optimizer?: OptimizerOptions;
  readonly transactions?: LockOptions & {
    concurrency?: TransactionConcurrency;
  };
  readonly storage: StorageDriver;
  readonly clock?: () => Date;
  readonly namespace?: string;
  readonly resources?: Partial<ResourceLimits>;
  readonly cursorEncryption?: CursorKeyring;
  readonly accessScope?: {
    readonly tenant: string;
    readonly currentTenant: () => string | undefined;
  };
}
```

## duraxisDriverContext

Engine/extension or supporting type. [Declaration](../../packages/core/src/config.ts).

```ts
function duraxisDriverContext(options: DuraxisConnectionOptions): DuraxisDriverContext;
```

## DuraxisDriverContext

Engine/extension or supporting type. [Declaration](../../packages/core/src/config.ts).

```ts
export interface DuraxisDriverContext {
  readonly root: string;
  readonly directory: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly resolvePath: (path: string) => string;
}
```

## DuraxisMetrics

Engine/extension or supporting type. [Declaration](../../packages/core/src/database/duraxis-database.ts).

```ts
export interface DuraxisMetrics {
  readonly physical?: Readonly<Record<string, unknown>>;
  readonly physicalMaintenance?: Readonly<Record<string, unknown>>;
  readonly statisticsRefreshes: number;
  readonly statisticsRefreshFailures: number;
  readonly statisticsMaintenanceMs: number;
  readonly mutations: Readonly<MutationMetrics>;
  readonly concurrency: Readonly<ConcurrencyMetrics>;
  readonly transactionsStarted: number;
  readonly transactionsCommitted: number;
  readonly transactionConflicts: number;
  readonly commitOutcomesUnknown: number;
  readonly commitDurationMs: number;
  readonly queries: number;
  readonly queryDurationMs: number;
  readonly garbageCollections: number;
  readonly garbageCollectionDurationMs: number;
  readonly resources: ReturnType<ResourceScope["metrics"]>;
  readonly storage?: ReturnType<NonNullable<StorageDriver["getMetrics"]>>;
}
```

## EffectivePhysicalConfiguration

Engine/extension or supporting type. [Declaration](../../packages/core/src/physical/configuration-model.ts).

```ts
export interface EffectivePhysicalConfiguration {
  readonly engine: PhysicalEngineName;
  readonly codec: {
    readonly id: string;
    readonly formatIdentity: string;
    readonly builtIn: boolean;
  };
  readonly driver: {
    readonly kind: PhysicalDriverName;
    readonly boundedReads: boolean;
    readonly authenticatedRanges: boolean;
    readonly rangeReadMode: "available" | "complete-record-fallback";
    readonly singleRuntime: boolean;
    readonly costProfile: "memory" | "disk" | "s3" | "custom";
  };
  readonly policies: {
    readonly records: string;
    readonly indexes: string;
    readonly indexPages: {
      readonly minBytes: number;
      readonly targetBytes: number;
      readonly maxBytes: number;
      readonly leafBytes: number;
      readonly internalBytes: number;
      readonly overrides: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    } | null;
    readonly maintenance: "manual" | "automatic";
  };
  readonly optimizer: {
    readonly profile: OptimizerProfile | null;
    readonly strategy: string;
    readonly objective: string;
    readonly storageProfile: string;
  };
  readonly maturity: PhysicalCompositionMaturity;
  readonly resolution: readonly string[];
}
```

## EmptyResult

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class EmptyResult implements QueryOperator {
  name: "EmptyResult";
  execute(): AsyncIterable<QueryRow>;
}
```

## encodeCompositeKey

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/index-key.ts).

```ts
function encodeCompositeKey(parts: readonly IndexKeyPart[]): Uint8Array;
```

## EncodedIndexBounds

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/index-key.ts).

```ts
export interface EncodedIndexBounds {
  readonly gt?: Uint8Array;
  readonly gte?: Uint8Array;
  readonly lt?: Uint8Array;
  readonly lte?: Uint8Array;
}
```

## encodeDocument

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
function encodeDocument(document: DocumentRecord, limits?: Readonly<ResourceLimits>): Uint8Array;
```

## encodeIdentifier

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/index-key.ts).

```ts
function encodeIdentifier(id: PrimaryKeyValue): Uint8Array;
```

## encodeQueryCursor

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/cursor.ts).

```ts
function encodeQueryCursor(
  generation: string,
  schema: CollectionDefinition,
  query: LogicalQuery,
  row: QueryRow,
  keys: CursorKeyring,
  namespace?: string,
): string;
```

## encodeScalar

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/index-key.ts).

```ts
function encodeScalar(value: IndexScalar, order?: IndexOrder): Uint8Array;
```

## encodeSecondaryKey

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/index-key.ts).

```ts
function encodeSecondaryKey(
  value: IndexScalar | readonly IndexScalar[],
  id?: PrimaryKeyValue,
  orders?: readonly IndexOrder[],
): Uint8Array;
```

## EncryptedValueMetadata

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
/** @experimental Identifies the format and resolved key of an encrypted value. */
export interface EncryptedValueMetadata {
  /** Version of the encrypted value format, independent of the schema version. */
  readonly version: number;
  /** Key used at write time, even when the field uses the default key. */
  readonly keyId: string;
}
```

## EncryptionKeyInspectionOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/database/duraxis-database.ts).

```ts
/** @experimental Resume with the continuation from the last successful batch. */
export interface EncryptionKeyInspectionOptions extends Omit<
  TraversalOptions,
  "maxErrors" | "maxDepth"
> {
  /** Maximum primary entries consumed, including skipped entries. Omit for a full scan. */
  readonly maxRecords?: number;
  readonly continuation?: string;
}
```

## EncryptionKeyReferenceReport

Engine/extension or supporting type. [Declaration](../../packages/core/src/database/duraxis-database.ts).

```ts
/** @experimental Cumulative counts for the current snapshot. Excludes backups and other instances. */
export type EncryptionKeyReferenceReport = {
  /** Stored values using the inspected key on fields without an explicit keyId. */
  readonly defaultFields: number;
  /** Stored values using the inspected key on fields with an explicit keyId. */
  readonly explicitFields: number;
  /** Field declarations that specify this keyId, including those in empty collections. */
  readonly schemaReferences: number;
  /** Whether this instance uses the inspected key by default for new writes. */
  readonly isActiveKey: boolean;
} & (
  | {
      readonly complete: true;
      readonly continuation: null;
    }
  | {
      readonly complete: false;
      readonly continuation: string;
    }
);
```

## EncryptionKeyRotationResult

Engine/extension or supporting type. [Declaration](../../packages/core/src/database/duraxis-database.ts).

```ts
/** @experimental Counts rewritten fields in this call. Only a completed verification reports dependencies. */
export type EncryptionKeyRotationResult = {
  readonly rotatedFields: number;
} & (
  | {
      readonly complete: false;
      readonly continuation: string;
      readonly references: null;
    }
  | {
      readonly complete: true;
      readonly continuation: null;
      readonly references: Extract<
        EncryptionKeyReferenceReport,
        {
          complete: true;
        }
      >;
    }
);
```

## EntityDiscoveryOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/config.ts).

```ts
export interface EntityDiscoveryOptions {
  readonly directories?: readonly string[];
  readonly allowEmpty?: boolean;
}
```

## estimateBytes

Engine/extension or supporting type. [Declaration](../../packages/core/src/resources/resource-manager.ts).

```ts
function estimateBytes(
  value: unknown,
  maximum?: number,
  maxDepth?: number,
  inspect?: (value: unknown, depth: number) => void,
): number;
```

## estimatePlanCost

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/cost-model.ts).

```ts
function estimatePlanCost(
  plan: PhysicalPlan,
  query: LogicalQuery,
  statistics: CollectionStatistics,
  schema: CollectionDefinition,
  profile: StorageCostProfile,
  objective: OptimizationObjective,
  materialization?: MaterializationEstimate,
  joins?: {
    readonly requests: number;
    readonly bytes: number;
    readonly rows: number;
    readonly cpu: number;
    readonly memory: number;
    readonly details?: readonly JoinCostEstimate[];
  },
): PlanCost;
```

## estimateSelectivity

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/statistics/selectivity-estimator.ts).

```ts
function estimateSelectivity(
  predicate: QueryPredicate | undefined,
  statistics: CollectionStatistics,
): SelectivityEstimate;
```

## evaluatePredicate

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/predicate.ts).

```ts
function evaluatePredicate(
  schema: CollectionDefinition,
  document: DocumentRecord,
  predicate: QueryPredicate,
  id?: PrimaryKeyValue,
): boolean;
```

## ExecutionOperatorDescription

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/physical-plan.ts).

```ts
export interface ExecutionOperatorDescription {
  readonly operator: string;
  readonly collection?: string;
  readonly alias?: string;
  readonly input?: ExecutionOperatorDescription;
}
```

## explainMutationPlan

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation-explain.ts).

```ts
function explainMutationPlan(
  plan: PhysicalPlan,
  operation: "update" | "delete",
  pessimistic?: boolean,
): MutationExplainResult;
```

## explainPhysicalPlan

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/explain.ts).

```ts
function explainPhysicalPlan(plan: PhysicalPlan): ExplainResult;
```

## ExplainResult

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/physical-plan.ts).

```ts
export interface ExplainResult {
  readonly planningDurationMs?: number;
  readonly optimizer?: OptimizerDiagnostics;
  readonly distinctStrategy?: PhysicalPlan["distinctStrategy"];
  readonly aggregationStrategy?: PhysicalPlan["aggregationStrategy"];
  readonly indexOnly?: boolean;
  readonly documentFetchRequired?: boolean;
  readonly requiredFields?: readonly string[];
  readonly groupingOrder?: readonly string[];
  readonly boundaryOptimization?: "min" | "max";
  readonly topK?: boolean;
  readonly lateMaterialization?: boolean;
  readonly operatorTree: ExecutionOperatorDescription;
  readonly materialization: readonly string[];
  readonly plan: PhysicalPlan;
  readonly selectedIndexes: readonly string[];
  readonly operators: readonly string[];
  readonly residualFilter: QueryPredicate | null;
}
```

## FieldConstraint

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/predicate-analyzer.ts).

```ts
export interface FieldConstraint {
  readonly field: string;
  readonly hasEquality: boolean;
  readonly equality?: IndexScalar;
  readonly in?: readonly IndexScalar[];
  readonly gt?: IndexScalar;
  readonly gte?: IndexScalar;
  readonly lt?: IndexScalar;
  readonly lte?: IndexScalar;
  readonly predicates: readonly QueryPredicate[];
}
```

## fieldDefinition

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
function fieldDefinition(schema: CollectionDefinition, name: string): FieldDefinition | undefined;
```

## FieldDefinition

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
export interface FieldDefinition extends GenerationRule {
  readonly unique?: boolean;
  /** @experimental */
  readonly encrypted?: FieldEncryptionOptions;
}
```

## FieldEncryptionOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
/** @experimental Randomized field encryption policy. */
export interface FieldEncryptionOptions {
  readonly mode: "randomized";
  readonly keyId?: string;
}
```

## FieldStatistics

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/statistics/statistics.types.ts).

```ts
export interface FieldStatistics {
  readonly field: string;
  readonly averageBytes: number;
  readonly nullFraction: number;
  readonly missingFraction: number;
  readonly distinctValues: number;
  readonly distinctValuesExact: boolean;
  readonly valueCounts: readonly {
    readonly value: IndexScalar;
    readonly count: number;
  }[];
}
```

## FieldType

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
export type FieldType = "string" | "number" | "boolean" | "date" | "json";
```

## Filter

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class Filter implements QueryOperator {
  name: "Filter";
  ordering: any;
  constructor(
    input: QueryOperator,
    predicate: QueryPredicate,
    collection: string,
    schemaOverride?: CollectionDefinition,
  );
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## ForeignKeyDefinition

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
export interface ForeignKeyDefinition {
  readonly name: string;
  readonly field: string;
  readonly references: {
    readonly collection: string;
    readonly field: "$id";
  };
  readonly onDelete: ReferentialAction;
}
```

## ForeignKeyManager

Engine/extension or supporting type. [Declaration](../../packages/core/src/relations/foreign-key-manager.ts).

```ts
class ForeignKeyManager {
  #primary: PrimaryIndex;
  #records: RecordStorageStrategy;
  #secondary: SecondaryIndexManager;
  #keys: PhysicalStorageContext;
  constructor(storage: StorageDriver, keys?: StorageKeyManager, nodes?: BPlusTreeNodeIO);
  prepare(
    snapshot: Snapshot,
    sourceWrites: ReadonlyMap<string, PendingWrite>,
    sourceCatalog: ReadonlyMap<string, CollectionDefinition>,
    targetWrites?: Map<string, PendingWrite>,
    clock?: () => Date,
    options?: ForeignKeyPreparationOptions,
  ): Promise<Map<string, PendingWrite>>;
  validateReferences(
    snapshot: Snapshot,
    writes: ReadonlyMap<string, PendingWrite>,
    schema: CollectionDefinition,
    document: DocumentRecord,
    options?: ForeignKeyPreparationOptions,
  ): Promise<void>;
}
```

## ForeignKeyViolationError

Engine/extension or supporting type. [Declaration](../../packages/core/src/errors/foreign-key.error.ts).

```ts
class ForeignKeyViolationError extends Error {
  constructor(message: string, collection: string, constraint: string, reference: string);
}
```

## GarbageCollectionOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/gc/garbage-collector.ts).

```ts
export interface GarbageCollectionOptions extends TraversalOptions {
  readonly dryRun?: boolean;
  readonly exclusiveMaintenance?: boolean;
  readonly olderThanMs?: number;
  readonly batchSize?: number;
  readonly signal?: AbortSignal;
  readonly continueOnError?: boolean;
  readonly maxMarkBytes?: number;
  readonly maxReferences?: number;
}
```

## GarbageCollectionReport

Engine/extension or supporting type. [Declaration](../../packages/core/src/gc/garbage-collector.ts).

```ts
export interface GarbageCollectionReport {
  readonly scanned: number;
  readonly nodesScanned: number;
  readonly reachable: number;
  readonly candidates: number;
  readonly deleted: number;
  readonly failed: number;
  readonly commitsScanned: number;
  readonly durationMs: number;
  readonly dryRun: boolean;
  readonly physicalInventory: boolean;
}
```

## GarbageCollector

Engine/extension or supporting type. [Declaration](../../packages/core/src/gc/garbage-collector.ts).

```ts
class GarbageCollector {
  constructor(
    storage: StorageDriver,
    keys: StorageKeyManager,
    activeSnapshots: () => readonly Snapshot[],
    scanner?: ReachabilityScanner | undefined,
    resourceParent?: ResourceScope,
  );
  collect(options?: GarbageCollectionOptions): Promise<GarbageCollectionReport>;
}
```

## GeneratedStrategy

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/generated-value.ts).

```ts
export type GeneratedStrategy = "uuid" | "uuidv7" | "increment";
```

## HistoryPage

Engine/extension or supporting type. [Declaration](../../packages/core/src/recovery/recovery-manager.ts).

```ts
export interface HistoryPage {
  readonly checked: number;
  readonly next: string | null;
  readonly head: string | null;
}
```

## HistoryPageOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/recovery/recovery-manager.ts).

```ts
export interface HistoryPageOptions extends TraversalOptions {
  readonly pageSize?: number;
  readonly start?: string | null;
}
```

## indexedValue

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
function indexedValue(
  document: DocumentRecord,
  field: string,
  definition?: FieldDefinition,
  id?: PrimaryKeyValue,
): IndexScalar | undefined;
```

## IndexEntry

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/bptree/bptree-node.ts).

```ts
export interface IndexEntry {
  readonly key: Uint8Array;
  readonly value: Uint8Array;
}
```

## IndexFieldDefinition

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
export interface IndexFieldDefinition {
  readonly field: string;
  readonly order: IndexOrder;
}
```

## indexFields

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
function indexFields(index: SecondaryIndexDefinition): readonly IndexFieldDefinition[];
```

## indexId

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
function indexId(collection: string, index: string): string;
```

## IndexKeyPart

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/index-key.ts).

```ts
export interface IndexKeyPart {
  readonly value: IndexScalar;
  readonly order?: IndexOrder;
}
```

## IndexOrder

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
export type IndexOrder = "ASC" | "DESC";
```

## indexRangeBounds

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/index-key.ts).

```ts
function indexRangeBounds(options: {
  readonly gt?: readonly IndexScalar[];
  readonly gte?: readonly IndexScalar[];
  readonly lt?: readonly IndexScalar[];
  readonly lte?: readonly IndexScalar[];
  readonly orders?: readonly IndexOrder[];
}): EncodedIndexBounds;
```

## IndexRequiredError

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/access-policy.ts).

```ts
class IndexRequiredError extends Error {
  constructor(
    collection: string,
    reason: string,
    operation?: string,
    predicateFields?: readonly string[],
  );
}
```

## IndexScalar

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
export type IndexScalar = string | number | boolean | Date | null;
```

## IndexStatistics

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/statistics/statistics.types.ts).

```ts
export interface IndexStatistics {
  readonly index: string;
  readonly entryCount: number;
  readonly distinctPrefixes: readonly number[];
  readonly distinctPrefixesExact: readonly boolean[];
  readonly averageEntryBytes: number;
}
```

## Intersection

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class Intersection extends SetOperator {
  name: "Intersection";
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## InvalidForeignKeyDefinitionError

Engine/extension or supporting type. [Declaration](../../packages/core/src/errors/foreign-key.error.ts).

```ts
class InvalidForeignKeyDefinitionError extends Error {
  constructor(message: string);
}
```

## isDuraxisConfiguration

Engine/extension or supporting type. [Declaration](../../packages/core/src/config.ts).

```ts
function isDuraxisConfiguration(value: unknown): value is DuraxisConfiguration;
```

## iterateBatch

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation-batch.ts).

```ts
function iterateBatch<T>(input: BatchInput<T>, signal?: AbortSignal): AsyncIterable<T>;
```

## JoinedRoots

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/batched-index-join.ts).

```ts
class JoinedRoots implements QueryOperator {
  name: "JoinedRoots";
  ordering: any;
  constructor(
    input: QueryOperator,
    collection: string,
    orders?: readonly QueryOrder[],
    retainMatches?: boolean,
    schemaOverride?: CollectionDefinition,
  );
  execute(context: QueryContext): AsyncIterable<QueryRow>;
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

## Limit

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class Limit implements QueryOperator {
  name: "Limit";
  ordering: any;
  constructor(input: QueryOperator, count: number);
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## LockOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/concurrency/record-lock-manager.ts).

```ts
export interface LockOptions {
  mode?: "pessimistic_write";
  onLocked?: "wait" | "nowait" | "skip_locked";
  timeout?: number;
  signal?: AbortSignal;
  snapshotAdvancement?: boolean;
  recoveryClockSkewMs?: number | false;
  ancestorTransactionIds?: readonly string[];
}
```

## LockOwnershipLostError

Engine/extension or supporting type. [Declaration](../../packages/core/src/concurrency/record-lock-manager.ts).

```ts
class LockOwnershipLostError extends Error {}
```

## LockUnavailableError

Engine/extension or supporting type. [Declaration](../../packages/core/src/concurrency/record-lock-manager.ts).

```ts
class LockUnavailableError extends Error {}
```

## LogicalIndexRange

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/query.ts).

```ts
export interface LogicalIndexRange {
  readonly gt?: IndexScalar;
  readonly gte?: IndexScalar;
  readonly lt?: IndexScalar;
  readonly lte?: IndexScalar;
}
```

## LogicalJoin

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/query.ts).

```ts
export interface LogicalJoin {
  readonly type: "inner" | "left";
  readonly source: string;
  readonly alias: string;
  readonly collection: string;
  readonly keys: readonly {
    readonly source: string;
    readonly target: string;
  }[];
  readonly on?: QueryPredicate;
}
```

## LogicalQuery

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/query.ts).

```ts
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
```

## ManifestReachabilityScanner

Engine/extension or supporting type. [Declaration](../../packages/core/src/gc/reachability-scanner.ts).

```ts
class ManifestReachabilityScanner implements ReachabilityScanner {
  constructor(keys: StorageKeyManager, storage: StorageDriver);
  scan(snapshot: Snapshot, options?: ReachabilityOptions): Promise<ReadonlySet<string>>;
}
```

## ManifestSnapshotReader

Engine/extension or supporting type. [Declaration](../../packages/core/src/snapshots/snapshot-reader.ts).

```ts
class ManifestSnapshotReader implements SnapshotReader {
  constructor(storage: StorageDriver, snapshot: Snapshot, keys: StorageKeyManager);
  get(key: string): Promise<Uint8Array | null>;
}
```

## MaterializationStrategy

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/cost-model.ts).

```ts
export type MaterializationStrategy = MaterializationEstimate["strategy"];
```

## materialize

Engine/extension or supporting type. [Declaration](../../packages/core/src/resources/resource-manager.ts).

```ts
function materialize<T>(
  scope: ResourceScope,
  limits: ResourceLimits,
): { add(value: T): void; close(): void };
```

## MultipleRecordsFoundError

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation.types.ts).

```ts
class MultipleRecordsFoundError extends Error {
  constructor(collection: string);
}
```

## MutationExplainResult

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation-explain.ts).

```ts
export interface MutationExplainResult extends ExplainResult {
  readonly operation: "update" | "delete";
  readonly collection: string;
  readonly accessPolicy: "require-index";
  readonly accessPath: string;
  readonly fullCollectionScan: false;
  readonly fullIndexScan: false;
  readonly expectedLockStrategy: "optimistic-conflict-detection" | "record-ownership";
  readonly limitations: readonly string[];
}
```

## MutationMetrics

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation-metrics.ts).

```ts
export interface MutationMetrics {
  pendingWritesExamined: number;
  primaryLookups: number;
  secondaryIndexLookups: number;
  updateOperations: number;
  deleteOperations: number;
  batchInputOperations: number;
  matchedRecords: number;
  modifiedRecords: number;
  deletedRecords: number;
  skippedRecords: number;
  /** Documents inspected by statement selection; storage counters also cover protected reads and commits. */
  documentsExamined: number;
  indexEntriesExamined: number;
  btreeNodesVisited: number;
  storageReads: number;
  rejectedUnindexedMutations: number;
  durationMs: number;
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

## MutationResult

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation.types.ts).

```ts
export interface MutationResult {
  readonly matchedCount: number;
  readonly modifiedCount: number;
  readonly deletedCount: number;
  readonly skippedCount: number;
  readonly missingCount: number;
  readonly ids?: readonly PrimaryKeyValue[];
  readonly entities?: readonly {
    readonly id: PrimaryKeyValue;
    readonly document: DocumentRecord;
  }[];
}
```

## NodeId

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/bptree/bptree-node.ts).

```ts
export type NodeId = string;
```

## normalizeCollection

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
function normalizeCollection(
  schema: CollectionDefinition,
  limits?: Readonly<ResourceLimits>,
): CollectionDefinition;
```

## normalizeColumnValue

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/generated-value.ts).

```ts
function normalizeColumnValue(
  rule: GenerationRule,
  value: unknown,
  limits?: Readonly<ResourceLimits>,
): unknown;
```

## normalizeDuraxisConnection

Engine/extension or supporting type. [Declaration](../../packages/core/src/config.ts).

```ts
function normalizeDuraxisConnection(
  options: DuraxisConnectionOptions,
): NormalizedDuraxisConnectionOptions;
```

## OperationCancelledError

Engine/extension or supporting type. [Declaration](../../packages/core/src/resources/resource-manager.ts).

```ts
class OperationCancelledError extends Error {
  constructor(message?: string);
}
```

## OperatorOrdering

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
export interface OperatorOrdering {
  readonly fields: readonly QueryOrder[];
  readonly deterministic: boolean;
}
```

## OptimizationObjective

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/optimizer-options.ts).

```ts
export type OptimizationObjective =
  "balanced" | "latency" | "throughput" | "memory" | "monetary-cost";
```

## OptimizerDiagnostics

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/cost-based-planner.ts).

```ts
export interface OptimizerDiagnostics {
  readonly materializationEstimate?: MaterializationEstimate;
  readonly requestedStrategy: OptimizerStrategy;
  readonly effectiveStrategy: "rule-based" | "cost-based";
  readonly objective: OptimizationObjective;
  readonly statistics: "available" | "missing" | "stale" | "incompatible";
  readonly statisticsConfidence: number;
  readonly candidates: readonly CandidateDiagnostic[];
  readonly selectedCandidate: string;
  readonly shadowCandidate?: string;
  readonly fallbackReason?: string;
  readonly estimatedSavings?: number;
  readonly planningWork: number;
  readonly materialization: MaterializationStrategy;
  readonly materializationReason: string;
}
```

## OptimizerOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/optimizer-options.ts).

```ts
export interface OptimizerOptions {
  /** Opt-in preset. Existing explicit fields below override its defaults. */
  readonly profile?: OptimizerProfile;
  readonly statistics?: {
    readonly autoAnalyze?: boolean;
    readonly persist?: boolean;
    readonly sampleRecords?: number;
    readonly maxBytes?: number;
    readonly maxRequests?: number;
    readonly maxDurationMs?: number;
    readonly maxWorkingBytes?: number;
    readonly maxAgeMs?: number;
    readonly minRefreshIntervalMs?: number;
    readonly mutationFraction?: number;
  };
  readonly strategy?: OptimizerStrategy;
  readonly objective?: OptimizationObjective;
  readonly storageProfile?: "auto" | "memory" | "disk" | "s3" | StorageCostProfile;
  readonly minimumImprovement?: number;
  readonly materialization?: {
    readonly strategy?: "adaptive" | "full-document";
    readonly maxRanges?: number;
    readonly directoryCacheBytes?: number;
  };
  readonly maxCandidates?: number;
  readonly maxPlanningWork?: number;
  readonly maxPlanningBytes?: number;
  readonly maxStatisticsBytes?: number;
}
```

## OptimizerProfile

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/optimizer-options.ts).

```ts
/** Named presets that resolve to existing cost-based objectives. */
export type OptimizerProfile = "balanced" | "latency" | "throughput" | "memory" | "storage-cost";
```

## OptimizerStrategy

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/optimizer-options.ts).

```ts
export type OptimizerStrategy = "rule-based" | "cost-based" | "shadow";
```

## parseRecordKey

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
function parseRecordKey(key: string): { collection: string; id: PrimaryKeyValue } | null;
```

## PHYSICAL_COMPOSITION_CATALOG

Engine/extension or supporting type. [Declaration](../../packages/core/src/physical/configuration-model.ts).

```ts
const PHYSICAL_COMPOSITION_CATALOG: readonly PhysicalCompositionCatalogEntry[];
```

## PhysicalAccess

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/physical-plan.ts).

```ts
export type PhysicalAccess =
  | (AccessBase & {
      readonly type: "collection-scan";
    })
  | (AccessBase & {
      readonly type: "empty";
    })
  | (AccessBase & {
      readonly type: "primary-multi-lookup";
      readonly ids: readonly PrimaryKeyValue[];
    })
  | (AccessBase & {
      readonly type: "primary-range-scan";
      readonly range: LogicalIndexRange;
    })
  | (AccessBase & {
      readonly type: "secondary-multi-lookup";
      readonly index: string;
      readonly prefix: readonly IndexScalar[];
      readonly values: readonly IndexScalar[];
    })
  | (AccessBase & {
      readonly type: "primary-lookup";
      readonly id: PrimaryKeyValue;
    })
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
  | (AccessBase & {
      readonly type: "union";
      readonly inputs: readonly PhysicalAccess[];
    })
  | (AccessBase & {
      readonly type: "intersection";
      readonly inputs: readonly PhysicalAccess[];
    });
```

## PhysicalCompositionCatalogEntry

Engine/extension or supporting type. [Declaration](../../packages/core/src/physical/configuration-model.ts).

```ts
export interface PhysicalCompositionCatalogEntry {
  readonly engine: PhysicalEngineName;
  readonly codec: BuiltInCodecName;
  readonly driver: Exclude<PhysicalDriverName, "custom">;
  readonly maturity: ConfigurationMaturity;
  readonly reason: string;
  readonly recordPolicies: readonly string[];
  readonly indexPolicies: readonly string[];
  readonly maintenanceModes: readonly ("manual" | "automatic")[];
  /** Status is assigned per exact policy combination; maintenance mode is independent of fixed-policy stability. */
  readonly policyProfiles: readonly PhysicalPolicyProfile[];
}
```

## physicalCompositionMaturity

Engine/extension or supporting type. [Declaration](../../packages/core/src/physical/configuration-model.ts).

```ts
function physicalCompositionMaturity(
  input: PhysicalCompositionMaturityInput,
): PhysicalCompositionMaturity;
```

## PhysicalCompositionMaturity

Engine/extension or supporting type. [Declaration](../../packages/core/src/physical/configuration-model.ts).

```ts
export interface PhysicalCompositionMaturity {
  readonly status: ConfigurationMaturity;
  readonly reason: string;
  readonly fixedPolicyStatus: ConfigurationMaturity;
  readonly automaticMaintenanceStatus: ConfigurationMaturity;
}
```

## PhysicalCompositionMaturityInput

Engine/extension or supporting type. [Declaration](../../packages/core/src/physical/configuration-model.ts).

```ts
export interface PhysicalCompositionMaturityInput {
  readonly engine: PhysicalEngineName;
  readonly codecName: string;
  readonly driverName: PhysicalDriverName;
  /** Omitted or custom provenance never qualifies for a built-in catalog row. */
  readonly codecProvenance?: BuiltInCodecName | "custom";
  readonly driverProvenance?: Exclude<PhysicalDriverName, "custom"> | "custom";
  readonly recordPolicy: string;
  readonly indexPolicy: string;
  readonly maintenanceMode: "manual" | "automatic";
}
```

## PhysicalDriverName

Engine/extension or supporting type. [Declaration](../../packages/core/src/physical/configuration-model.ts).

```ts
export type PhysicalDriverName = "memory" | "disk" | "s3" | "custom";
```

## PhysicalEngineName

Engine/extension or supporting type. [Declaration](../../packages/core/src/physical/configuration-model.ts).

```ts
export type PhysicalEngineName = "cpse" | "apse";
```

## PhysicalJoin

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/physical-plan.ts).

```ts
export interface PhysicalJoin extends LogicalJoin {
  readonly indexPredicate?: QueryPredicate;
  readonly indexOnly?: boolean;
  readonly scanFallback?: boolean;
  readonly sourceCollection: string;
  readonly strategy: "batched-index-join";
  readonly index: string;
  readonly batchSize: number;
  readonly cacheEntries: number;
}
```

## PhysicalPlan

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/physical-plan.ts).

```ts
export interface PhysicalPlan {
  readonly optimizer?: OptimizerDiagnostics;
  readonly distinctStrategy?: "streaming" | "hash";
  readonly requiredFields?: readonly string[];
  readonly indexOnly?: boolean;
  readonly aggregationStrategy?: "global" | "streaming" | "hash" | "projection";
  readonly boundary?: "min" | "max";
  readonly lateMaterialization?: boolean;
  readonly relational?: RelationalSelection;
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
```

## PhysicalPolicyProfile

Engine/extension or supporting type. [Declaration](../../packages/core/src/physical/configuration-model.ts).

```ts
export interface PhysicalPolicyProfile {
  readonly records: string;
  readonly indexes: string;
  readonly maintenance: "manual" | "automatic";
  readonly status: ConfigurationMaturity;
  readonly reason: string;
}
```

## PlanCompiler

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/plan-compiler.ts).

```ts
class PlanCompiler {
  compile(plan: PhysicalPlan, catalog: ReadonlyMap<string, CollectionDefinition>): QueryOperator;
}
```

## PlanCost

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/cost-model.ts).

```ts
export interface PlanCost {
  readonly joinEstimates?: readonly JoinCostEstimate[];
  readonly estimatedRows: number;
  readonly entriesExamined: number;
  readonly storageRequests: number;
  readonly physicalBytesRead: number;
  readonly documentRetrievals: number;
  readonly cpuWork: number;
  readonly peakMemoryBytes: number;
  readonly startupCost: number;
  readonly totalCost: number;
  readonly monetaryCostUsd?: number;
  readonly confidence: number;
  readonly materialization: MaterializationStrategy;
}
```

## planningContext

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/query-planner.ts).

```ts
function planningContext(
  query: LogicalQuery,
  input: Omit<PlanningContext, "schemaSignature">,
): PlanningContext;
```

## PlanningContext

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/query-planner.ts).

```ts
export interface PlanningContext {
  readonly authenticatedRanges?: boolean;
  readonly collectionStatistics?: ReadonlyMap<string, CollectionStatistics>;
  readonly catalog: ReadonlyMap<string, CollectionDefinition>;
  readonly generation: string;
  readonly schemaSignature: string;
  readonly statistics?: CollectionStatistics;
  readonly options: ResolvedOptimizerOptions;
  readonly limits: Readonly<ResourceLimits>;
  readonly resources: ResourceScope;
  readonly hasPendingWrites: boolean;
  readonly hasSchemaChanges: boolean;
  readonly protectedSelection: boolean;
  readonly signal?: AbortSignal;
}
```

## PredicateAnalysis

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/predicate-analyzer.ts).

```ts
export interface PredicateAnalysis {
  readonly unsatisfiable?: boolean;
  readonly constraints: ReadonlyMap<string, FieldConstraint>;
  readonly conjuncts: readonly QueryPredicate[];
}
```

## PredicateAnalyzer

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/predicate-analyzer.ts).

```ts
class PredicateAnalyzer {
  analyze(predicate: QueryPredicate | undefined, schema: CollectionDefinition): PredicateAnalysis;
}
```

## prefixBounds

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/index-key.ts).

```ts
function prefixBounds(prefix: Uint8Array): EncodedIndexBounds;
```

## prefixSuccessor

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/index-key.ts).

```ts
function prefixSuccessor(prefix: Uint8Array): Uint8Array | null;
```

## primaryColumn

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
function primaryColumn(schema: CollectionDefinition): [string, FieldDefinition];
```

## primaryIdentity

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/primary-key.ts).

```ts
function primaryIdentity(value: PrimaryKeyValue): string;
```

## PrimaryIndex

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/primary/primary-index.ts).

```ts
class PrimaryIndex {
  tree: BPlusTree;
  constructor(storage: StorageDriver, keys: StorageKeyManager, nodes?: BPlusTreeNodeIO);
  getReference(
    manifest: Manifest,
    logicalKey: string,
    metrics?: ScanMetrics,
  ): Promise<string | null>;
  prepare(root: string | null, changes: ReadonlyMap<string, string | null>): Promise<string | null>;
  readObject(
    ref: string,
    options?: {
      readonly maxBytes?: number;
      readonly document?: boolean;
      readonly entity?: string;
      readonly schema?: CollectionDefinition;
      readonly maxDocumentBytes?: number;
      readonly decoding?: RecordDecodingContext;
      readonly resources?: ResourceScope;
    },
  ): Promise<Uint8Array>;
  referencesMany(
    manifest: Manifest,
    logicalKeys: readonly string[],
    options?: { signal?: AbortSignal; metrics?: ScanMetrics },
  ): AsyncIterable<{ key: string; ref: string }>;
  read(manifest: Manifest, logicalKey: string, metrics?: ScanMetrics): Promise<Uint8Array | null>;
  scanReferences(
    root: string | null,
    options?: ScanOptions,
  ): AsyncIterable<{ key: string; ref: string }>;
}
```

## PrimaryKeyCodec

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/primary-key.ts).

```ts
class PrimaryKeyCodec {
  static normalize(type: PrimaryKeyType, value: unknown): PrimaryKeyValue;
  static fromStored(type: PrimaryKeyType, value: unknown): PrimaryKeyValue;
  static encode(type: PrimaryKeyType, value: unknown): string;
  static decode(type: PrimaryKeyType, encoded: string): PrimaryKeyValue;
  static compare(type: PrimaryKeyType, left: unknown, right: unknown): number;
}
```

## PrimaryKeyType

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/primary-key.ts).

```ts
export type PrimaryKeyType = "string" | "number" | "date";
```

## PrimaryKeyValue

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/primary-key.ts).

```ts
export type PrimaryKeyValue = string | number | Date;
```

## PrimaryLookup

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class PrimaryLookup implements QueryOperator {
  name: "PrimaryLookup";
  ordering: OperatorOrdering;
  constructor(collection: string, id: PrimaryKeyValue);
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## PrimaryMultiLookup

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class PrimaryMultiLookup implements QueryOperator {
  name: "PrimaryMultiLookup";
  constructor(collection: string, ids: readonly PrimaryKeyValue[]);
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## PrimaryRangeScan

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class PrimaryRangeScan implements QueryOperator {
  name: "PrimaryRangeScan";
  constructor(collection: string, range: LogicalIndexRange);
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## primaryType

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
function primaryType(schema: CollectionDefinition): PrimaryKeyType;
```

## Projection

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class Projection implements QueryOperator {
  name: "Projection";
  ordering: any;
  constructor(input: QueryOperator, fields: readonly string[]);
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## QueryContext

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/context/query-context.ts).

```ts
class QueryContext {
  resources: ResourceScope;
  limits: Readonly<ResourceLimits>;
  metrics: QueryMetrics;
  get snapshot(): Snapshot;
  get catalog(): ReadonlyMap<string, CollectionDefinition>;
  constructor(
    storage: StorageDriver,
    snapshot: Snapshot,
    keys: StorageKeyManager,
    options?: QueryContextOptions,
  );
  get generation(): string;
  get signal(): AbortSignal;
  get isActive(): boolean;
  bindCancellation(close: () => Promise<unknown>): () => void;
  scanCollection(
    collection: string,
    options?: {
      readonly alias?: string;
      readonly direction?: "ASC" | "DESC";
      readonly limit?: number;
      readonly signal?: AbortSignal;
    },
  ): AsyncIterable<QueryRow>;
  normalizeId(collection: string, id: PrimaryKeyValue): PrimaryKeyValue;
  scanPrimaryRange(collection: string, range: LogicalIndexRange): AsyncIterable<QueryRow>;
  scanIndex(
    collection: string,
    index: string,
    options?: SecondaryIndexScanOptions,
  ): AsyncIterable<QueryRow>;
  scanPrimaryKeys(
    collection: string,
    range?: LogicalIndexRange,
    direction?: "ASC" | "DESC",
  ): AsyncIterable<QueryRow>;
  scanIndexOnly(
    collection: string,
    index: string,
    options?: SecondaryIndexScanOptions,
  ): AsyncIterable<QueryRow>;
  close(reason?: unknown, cleanup?: () => Promise<unknown>): void;
  cancel(reason?: unknown): void;
  assertActive(): void;
  setAnalysisBudget(requests: number, bytes: number, durationMs: number): void;
  get supportsAuthenticatedRanges(): boolean;
  prepareMaterialization(
    query: LogicalQuery,
    materializer: RecordMaterializer,
    statistics?: CollectionStatistics,
    collections?: ReadonlyMap<string, CollectionStatistics>,
  ): void;
  sampleCollection(
    collection: string,
    count: number,
    seed: number,
  ): AsyncIterable<{ row?: QueryRow; weight: number }>;
  getDocument(
    collection: string,
    id: PrimaryKeyValue,
    alias?: string,
  ): Promise<DocumentRecord | null>;
  getDocumentsMany(
    collection: string,
    ids: readonly PrimaryKeyValue[],
    keysOnly?: boolean,
    available?: ReadonlyMap<string, DocumentRecord>,
    alias?: string,
  ): AsyncIterable<QueryRow>;
  lookupMany(
    collection: string,
    indexName: string,
    prefixes: readonly (readonly IndexScalar[])[],
    indexOnly?: boolean,
    scanFallback?: boolean,
    indexPredicate?: QueryPredicate,
    alias?: string,
  ): AsyncIterable<QueryRow>;
}
```

## QueryContextOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/context/query-context.ts).

```ts
export interface QueryContextOptions {
  readonly accessPolicy?: AccessPolicy;
  readonly assertAccess?: () => void;
  readonly resources?: ResourceScope;
  readonly limits?: ResourceLimits;
  readonly writes?: ReadonlyMap<string, PendingWrite>;
  readonly catalog?: ReadonlyMap<string, CollectionDefinition>;
  readonly onIteratorStart?: () => void;
  readonly onIteratorEnd?: () => void;
  readonly onClose?: () => void;
  readonly onPendingCleanup?: (promise: Promise<unknown>) => void;
  readonly onCleanupFailure?: (error: unknown) => void;
}
```

## QueryExecutor

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/query-executor.ts).

```ts
class QueryExecutor {
  constructor(options?: QueryExecutorOptions);
  access(path: AccessPath): QueryOperator;
  execute(
    context: QueryContext,
    query: LogicalQuery,
    source: QueryOperator,
  ): AsyncIterable<QueryRow>;
  aggregate(
    context: QueryContext,
    query: AggregateQuery,
    source: QueryOperator,
  ): AsyncIterable<RelationalRow>;
  page(context: QueryContext, query: LogicalQuery, source: QueryOperator): Promise<QueryPage>;
}
```

## QueryExecutorOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/query-executor.ts).

```ts
export interface QueryExecutorOptions {
  readonly maxSortRowsInMemory?: number;
  readonly sortSpill?: SortSpillStore;
  readonly cursorEncryption?: CursorKeyring;
  readonly cursorNamespace?: string;
  readonly signal?: AbortSignal;
  readonly onMetrics?: (metrics: Readonly<QueryMetrics>) => void;
}
```

## QueryMemoryLimitError

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class QueryMemoryLimitError extends Error {
  constructor(message?: string);
}
```

## QueryMetrics

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/context/query-context.ts).

```ts
export interface QueryMetrics {
  physicalStorageRequests: number;
  outputRows: number;
  estimatedRows?: number;
  estimatedPhysicalBytesRead?: number;
  estimatedStorageRequests?: number;
  physicalBytesRead: number;
  fullDocumentReads: number;
  projectedDocumentReads: number;
  directoryReads: number;
  directoryCacheHits: number;
  rangeRequests: number;
  projectedPhysicalBytesRead: number;
  coalescedBytes: number;
  fieldsDecoded: number;
  materializationFallbacks: number;
  combinedMaterializations: number;
  lastMaterializationReason: string;
  planningDurationMs: number;
  aggregateInputRows: number;
  aggregateOutputRows: number;
  groupsCreated: number;
  indexOnlyExecutions: number;
  storageBytes: number;
  documentsRetrieved: number;
  peakWorkingBytes: number;
  lateMaterializationFetches: number;
  pendingWritesExamined: number;
  primaryLookups: number;
  secondaryIndexLookups: number;
  storageReads: number;
  storageWrites: number;
  nodesVisited: number;
  entriesExamined: number;
  recordsExamined: number;
  recordsReturned: number;
  cacheHits: number;
  cacheMisses: number;
  durationMs: number;
}
```

## QueryOperator

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
export interface QueryOperator {
  readonly name: string;
  readonly ordering?: OperatorOrdering;
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## QueryOrder

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/query.ts).

```ts
export interface QueryOrder {
  readonly field: string;
  readonly direction: IndexOrder;
}
```

## QueryPage

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/query-executor.ts).

```ts
export interface QueryPage {
  readonly rows: readonly QueryRow[];
  readonly nextCursor: string | null;
}
```

## QueryPlanner

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/query-planner.ts).

```ts
export interface QueryPlanner {
  plan(query: LogicalQuery, context: PlanningContext): PhysicalPlan;
}
```

## QueryPredicate

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/query.ts).

```ts
export type QueryPredicate =
  | {
      readonly type: "comparison";
      readonly field: string;
      readonly operator: ComparisonOperator;
      readonly value: IndexScalar;
    }
  | {
      readonly type: "in";
      readonly field: string;
      readonly values: readonly IndexScalar[];
    }
  | {
      readonly type: "isNull";
      readonly field: string;
    }
  | {
      readonly type: "isMissing";
      readonly field: string;
    }
  | {
      readonly type: "and";
      readonly predicates: readonly QueryPredicate[];
    }
  | {
      readonly type: "or";
      readonly predicates: readonly QueryPredicate[];
    }
  | {
      readonly type: "not";
      readonly predicate: QueryPredicate;
    };
```

## QueryRow

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/predicate.ts).

```ts
export interface QueryRow {
  readonly id: PrimaryKeyValue;
  readonly document: DocumentRecord;
  readonly bindings?: Readonly<Record<string, QueryRow | null>>;
  readonly matches?: readonly Readonly<Record<string, QueryRow | null>>[];
}
```

## ReachabilityScanner

Engine/extension or supporting type. [Declaration](../../packages/core/src/gc/reachability-scanner.ts).

```ts
export interface ReachabilityScanner {
  scan(snapshot: Snapshot, options?: ReachabilityOptions): Promise<ReadonlySet<string>>;
}
```

## recordKey

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
function recordKey(collection: string, id: PrimaryKeyValue): string;
```

## RecordLockManager

Engine/extension or supporting type. [Declaration](../../packages/core/src/concurrency/record-lock-manager.ts).

```ts
class RecordLockManager {
  tables: OwnershipTables;
  get pendingOwnership(): TransactionOwnership | undefined;
  constructor(
    storage: StorageDriver,
    keys?: StorageKeyManager,
    maxReadBytes?: number,
    resources?: ResourceScope | undefined,
    observe?: ConcurrencyObserver,
  );
  load(): Promise<{ head: AtomicControlHead; version: string | null }>;
  publish(
    head: AtomicControlHead,
    version: string | null,
    reconcile?: (head: AtomicControlHead) => Promise<boolean>,
  ): Promise<{ head: AtomicControlHead; version: string } | null>;
  acquire(
    resource: string | null,
    identity: TransactionOwnership | undefined,
    options?: LockOptions,
    transactionId?: string,
    validateSchema?: boolean,
  ): Promise<{ identity: TransactionOwnership; snapshot: Snapshot; resources: readonly string[] }>;
  acquireBatch(
    requested: readonly string[],
    identity: TransactionOwnership | undefined,
    options?: LockOptions,
    transactionId?: string,
    validateSchema?: boolean,
  ): Promise<{ identity: TransactionOwnership; snapshot: Snapshot; resources: readonly string[] }>;
  validate(head: AtomicControlHead, identity?: TransactionOwnership): Promise<void>;
  checkWrite(
    head: AtomicControlHead,
    resource: string,
    identity?: TransactionOwnership,
  ): Promise<void>;
  revoke(head: AtomicControlHead, identity: TransactionOwnership): Promise<AtomicControlHead>;
  renew(identity: TransactionOwnership): Promise<void>;
  rollback(identity: TransactionOwnership): Promise<void>;
  cleanup(options?: {
    limit?: number;
    afterLock?: string;
    afterLease?: string;
    signal?: AbortSignal;
  }): Promise<{
    removedLocks: number;
    removedLeases: number;
    nextLock?: string;
    nextLease?: string;
  }>;
  dispose(): void;
}
```

## RecordSelector

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation.types.ts).

```ts
export type RecordSelector =
  | {
      readonly id: PrimaryKeyValue;
      readonly where?: never;
    }
  | {
      readonly where: QueryPredicate;
      readonly id?: never;
    };
```

## RecoveryManager

Engine/extension or supporting type. [Declaration](../../packages/core/src/recovery/recovery-manager.ts).

```ts
class RecoveryManager {
  constructor(
    storage: StorageDriver,
    keys: StorageKeyManager,
    resources?: ResourceScope | undefined,
    sharedBudget?: TraversalBudget | undefined,
  );
  getCommitStatus(transactionId: string, options?: TraversalOptions): Promise<CommitStatus>;
  verifyHistory(options?: TraversalOptions): Promise<number>;
  verifyHistoryPage(options?: HistoryPageOptions): Promise<HistoryPage>;
}
```

## ReferencedRecordNotFoundError

Engine/extension or supporting type. [Declaration](../../packages/core/src/errors/foreign-key.error.ts).

```ts
class ReferencedRecordNotFoundError extends ForeignKeyViolationError {
  constructor(collection: string, constraint: string, reference: string);
}
```

## ReferencedRecordRestrictedError

Engine/extension or supporting type. [Declaration](../../packages/core/src/errors/foreign-key.error.ts).

```ts
class ReferencedRecordRestrictedError extends ForeignKeyViolationError {
  constructor(collection: string, constraint: string, reference: string);
}
```

## ReferenceQueryExecutor

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/testing/reference-query-executor.ts).

```ts
class ReferenceQueryExecutor {
  constructor(options?: QueryExecutorOptions);
  execute(context: QueryContext, query: LogicalQuery): AsyncIterable<QueryRow>;
  aggregate(context: QueryContext, query: AggregateQuery): AsyncIterable<RelationalRow>;
  page(context: QueryContext, query: LogicalQuery): Promise<QueryPage>;
}
```

## ReferentialAction

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
export type ReferentialAction = "RESTRICT" | "CASCADE" | "SET_NULL";
```

## RelationalExpression

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/relational.ts).

```ts
export type RelationalExpression =
  | {
      readonly type: "field";
      readonly field: string;
      readonly alias: string;
    }
  | {
      readonly type: "aggregate";
      readonly function: AggregateFunction;
      readonly field: string;
      readonly alias: string;
    };
```

## RelationalRow

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/relational.ts).

```ts
export type RelationalRow = Readonly<Record<string, IndexScalar>>;
```

## RelationalSelection

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/model/relational.ts).

```ts
export interface RelationalSelection {
  readonly select: readonly RelationalExpression[];
  readonly groupBy?: readonly string[];
  readonly having?: QueryPredicate;
  readonly distinct?: boolean;
}
```

## ResolvedOptimizerOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/optimizer-options.ts).

```ts
export interface ResolvedOptimizerOptions {
  readonly profile?: OptimizerProfile;
  readonly statistics: {
    readonly autoAnalyze: boolean;
    readonly persist: boolean;
    readonly sampleRecords: number;
    readonly maxBytes: number;
    readonly maxRequests: number;
    readonly maxDurationMs: number;
    readonly maxWorkingBytes: number;
    readonly maxAgeMs: number;
    readonly minRefreshIntervalMs: number;
    readonly mutationFraction: number;
  };
  readonly minimumImprovement: number;
  readonly materialization: {
    readonly strategy: "adaptive" | "full-document";
    readonly maxRanges: number;
    readonly directoryCacheBytes: number;
  };
  readonly strategy: OptimizerStrategy;
  readonly objective: OptimizationObjective;
  readonly storageProfile: Readonly<StorageCostProfile>;
  readonly maxCandidates: number;
  readonly maxPlanningWork: number;
  readonly maxPlanningBytes: number;
  readonly maxStatisticsBytes: number;
}
```

## resolveOptimizerOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/optimizer-options.ts).

```ts
function resolveOptimizerOptions(
  options?: OptimizerOptions,
  automatic?: "memory" | "disk" | "s3",
): ResolvedOptimizerOptions;
```

## Resource

Engine/extension or supporting type. [Declaration](../../packages/core/src/resources/resource-manager.ts).

```ts
export type Resource =
  | "workingBytes"
  | "writeBytes"
  | "writes"
  | "resultRows"
  | "resultBytes"
  | "transactions"
  | "queries"
  | "snapshots"
  | "iterators"
  | "pendingOperations"
  | "queuedOperations"
  | "spillBytes";
```

## ResourceAmounts

Engine/extension or supporting type. [Declaration](../../packages/core/src/resources/resource-manager.ts).

```ts
export type ResourceAmounts = Partial<Record<Resource, number>>;
```

## ResourceExhaustedError

Engine/extension or supporting type. [Declaration](../../packages/core/src/resources/resource-manager.ts).

```ts
class ResourceExhaustedError extends Error {
  constructor(resource: string, limit: number);
}
```

## resourceLimits

Engine/extension or supporting type. [Declaration](../../packages/core/src/resources/resource-manager.ts).

```ts
function resourceLimits(options?: Partial<ResourceLimits>): Readonly<ResourceLimits>;
```

## ResourceLimits

Engine/extension or supporting type. [Declaration](../../packages/core/src/resources/resource-manager.ts).

```ts
export interface ResourceLimits {
  readonly maxTransactionLocks: number;
  readonly maxSelectionCandidates: number;
  readonly maxConcurrentTransactions: number;
  readonly maxConcurrentQueries: number;
  readonly maxOpenSnapshots: number;
  readonly maxOpenIterators: number;
  readonly maxPendingOperations: number;
  readonly maxQueuedOperations: number;
  readonly maxPendingWrites: number;
  readonly maxPendingWriteBytes: number;
  readonly maxResultRows: number;
  readonly maxResultBytes: number;
  readonly maxQueryWorkingBytes: number;
  readonly maxTransactionWorkingBytes: number;
  readonly maxDatabaseWorkingBytes: number;
  readonly maxStorageReadBytes: number;
  readonly maxDocumentBytes: number;
  readonly maxDocumentDepth: number;
  readonly maxPredicateDepth: number;
  readonly maxPredicateNodes: number;
  readonly maxTransactionDurationMs: number;
  readonly maxQueryDurationMs: number;
  readonly maxSnapshotLifetimeMs: number;
  readonly maxSpillBytes: number;
}
```

## ResourceReservation

Engine/extension or supporting type. [Declaration](../../packages/core/src/resources/resource-manager.ts).

```ts
export interface ResourceReservation {
  resize(amounts: ResourceAmounts): void;
  release(): void;
  /** @internal Atomically moves this lease into another live scope. */
  transfer(target: ResourceScope, amounts: ResourceAmounts): ResourceReservation;
}
```

## ResourceScope

Engine/extension or supporting type. [Declaration](../../packages/core/src/resources/resource-manager.ts).

```ts
class ResourceScope {
  constructor(limits: ResourceAmounts, parent?: ResourceScope);
  child(limits: ResourceAmounts): ResourceScope;
  reserve(initial: ResourceAmounts): ResourceReservation;
  metrics(): { current: ResourceAmounts; highWater: ResourceAmounts };
  close(): void;
}
```

## RuleBasedPlanner

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/rule-based-planner.ts).

```ts
class RuleBasedPlanner {
  constructor(enumerator?: AccessPathEnumerator);
  plan(
    query: LogicalQuery,
    catalog: ReadonlyMap<string, CollectionDefinition>,
    limits?: { readonly maxPredicateDepth: number; readonly maxPredicateNodes: number },
  ): PhysicalPlan;
  planCandidate(
    query: LogicalQuery,
    catalog: ReadonlyMap<string, CollectionDefinition>,
    candidate: AccessCandidate,
    limits?: { readonly maxPredicateDepth: number; readonly maxPredicateNodes: number },
  ): PhysicalPlan;
}
```

## ScanMetrics

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/bptree/bptree-node.ts).

```ts
export interface ScanMetrics {
  nodesVisited: number;
  entriesExamined: number;
}
```

## ScanOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/bptree/bptree-node.ts).

```ts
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
```

## SCHEMA_TRANSFORMATION

Engine/extension or supporting type. [Declaration](../../packages/core/src/transactions/transaction.ts).

```ts
const SCHEMA_TRANSFORMATION: typeof SCHEMA_TRANSFORMATION;
```

## secondaryIndexBounds

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/secondary/secondary-index-manager.ts).

```ts
function secondaryIndexBounds(
  index: SecondaryIndexDefinition,
  options: SecondaryIndexScanOptions,
): EncodedIndexBounds;
```

## SecondaryIndexDefinition

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
export interface SecondaryIndexDefinition {
  readonly name: string;
  readonly unique: boolean;
  readonly fields?: readonly IndexFieldDefinition[];
  readonly field?: string;
}
```

## SecondaryIndexEntry

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/secondary/secondary-index-manager.ts).

```ts
export interface SecondaryIndexEntry {
  readonly id: PrimaryKeyValue;
  readonly key: Uint8Array;
}
```

## SecondaryIndexLogicalRange

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/secondary/secondary-index-manager.ts).

```ts
export interface SecondaryIndexLogicalRange {
  readonly gt?: IndexScalar;
  readonly gte?: IndexScalar;
  readonly lt?: IndexScalar;
  readonly lte?: IndexScalar;
}
```

## SecondaryIndexManager

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/secondary/secondary-index-manager.ts).

```ts
class SecondaryIndexManager {
  constructor(storage: StorageDriver, keys: StorageKeyManager, nodes?: BPlusTreeNodeIO);
  prepare(
    previousManifest: Manifest,
    nextPrimaryRoot: string | null,
    writes: ReadonlyMap<string, PendingWrite>,
    catalog: ReadonlyMap<string, CollectionDefinition>,
    resources?: ResourceScope,
    limits?: Readonly<ResourceLimits> | undefined,
  ): Promise<Map<string, string | null>>;
  scanIds(
    manifest: Manifest,
    collection: string,
    indexName: string,
    options?: SecondaryIndexScanOptions,
  ): AsyncIterable<SecondaryIndexEntry>;
  lookupIds(
    manifest: Manifest,
    collection: string,
    indexName: string,
    value: IndexScalar | readonly IndexScalar[],
    limit?: number,
  ): Promise<PrimaryKeyValue[]>;
  lookupMany(
    manifest: Manifest,
    collection: string,
    indexName: string,
    prefixes: readonly (readonly IndexScalar[])[],
    options?: { signal?: AbortSignal; metrics?: ScanMetrics },
  ): AsyncIterable<SecondaryIndexEntry>;
}
```

## SecondaryIndexRangeScan

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class SecondaryIndexRangeScan implements QueryOperator {
  name: "SecondaryIndexRangeScan";
  ordering: OperatorOrdering;
  constructor(
    collection: string,
    index: string,
    range: SecondaryRange,
    direction?: "ASC" | "DESC",
    ordering?: OperatorOrdering,
  );
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## SecondaryIndexScan

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class SecondaryIndexScan implements QueryOperator {
  name: "SecondaryIndexScan";
  ordering: OperatorOrdering;
  constructor(
    collection: string,
    index: string,
    direction?: "ASC" | "DESC",
    ordering?: OperatorOrdering,
  );
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## SecondaryIndexScanOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/secondary/secondary-index-manager.ts).

```ts
export interface SecondaryIndexScanOptions {
  readonly eq?: IndexScalar | readonly IndexScalar[];
  readonly prefix?: readonly IndexScalar[];
  readonly range?: SecondaryIndexLogicalRange;
  readonly gt?: readonly IndexScalar[];
  readonly gte?: readonly IndexScalar[];
  readonly lt?: readonly IndexScalar[];
  readonly lte?: readonly IndexScalar[];
  readonly direction?: "ASC" | "DESC";
  readonly limit?: number;
  readonly signal?: AbortSignal;
  readonly metrics?: ScanMetrics;
}
```

## SecondaryMultiLookup

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class SecondaryMultiLookup implements QueryOperator {
  name: "SecondaryMultiLookup";
  constructor(
    collection: string,
    index: string,
    prefix: readonly IndexScalar[],
    values: readonly IndexScalar[],
  );
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## SecondaryRange

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
export interface SecondaryRange {
  readonly prefix?: readonly IndexScalar[];
  readonly range?: SecondaryIndexLogicalRange;
  readonly gt?: readonly IndexScalar[];
  readonly gte?: readonly IndexScalar[];
  readonly lt?: readonly IndexScalar[];
  readonly lte?: readonly IndexScalar[];
}
```

## selectDuraxisConnection

Engine/extension or supporting type. [Declaration](../../packages/core/src/config.ts).

```ts
function selectDuraxisConnection(
  config: DuraxisConfiguration,
  name?: string,
): DuraxisConnectionOptions;
```

## SnapshotReader

Engine/extension or supporting type. [Declaration](../../packages/core/src/snapshots/snapshot-reader.ts).

```ts
export interface SnapshotReader {
  get(key: string): Promise<Uint8Array | null>;
}
```

## Sort

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class Sort implements QueryOperator {
  name: "Sort";
  ordering: OperatorOrdering;
  constructor(
    input: QueryOperator,
    collection: string,
    orders: readonly QueryOrder[],
    options?: { readonly maxRowsInMemory?: number; readonly spill?: SortSpillStore },
    schemaOverride?: CollectionDefinition,
  );
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## SortSpillStore

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
export interface SortSpillStore {
  write(rows: readonly QueryRow[] | AsyncIterable<QueryRow>): Promise<string>;
  read(handle: string): AsyncIterable<QueryRow>;
  delete(handle: string): Promise<void>;
}
```

## StatisticsCatalog

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/statistics/statistics-catalog.ts).

```ts
class StatisticsCatalog {
  constructor(resources: ResourceScope, maximumBytes?: number);
  set(statistics: CollectionStatistics): void;
  get(collection: string): CollectionStatistics | undefined;
  values(): readonly CollectionStatistics[];
  delete(collection: string): boolean;
  clear(): void;
}
```

## STORAGE_COST_PROFILES

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/optimizer-options.ts).

```ts
const STORAGE_COST_PROFILES: Readonly<
  Record<"memory" | "disk" | "s3", Readonly<StorageCostProfile>>
>;
```

## StorageCostProfile

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/planner/optimizer-options.ts).

```ts
export interface StorageCostProfile {
  readonly readEnvelopeBytes?: number;
  readonly requestCost: number;
  readonly sequentialReadCost: number;
  readonly randomReadCost: number;
  readonly readByteCost: number;
  readonly cpuUnitCost: number;
  readonly effectiveReadConcurrency: number;
  readonly pageBytes: number;
  readonly entriesPerPage: number;
  readonly requestPriceUsd?: number;
  readonly writeRequestPriceUsd?: number;
  readonly storagePricePerGbMonthUsd?: number;
  readonly transferPricePerGbUsd?: number;
  readonly monetaryUnitUsd?: number;
}
```

## Transaction

Application API. [Declaration](../../packages/core/src/transactions/transaction.ts).

```ts
class Transaction {
  [TRANSACTION_COMMIT_STORAGE](): StorageDriver;
  get requiresIndexedMutations(): boolean;
  get ownership(): TransactionOwnership | undefined;
  id: string;
  concurrency: TransactionConcurrency;
  signal: AbortSignal;
  resources: ResourceScope;
  limits: Readonly<ResourceLimits>;
  constructor(
    storage: StorageDriver,
    snapshot: Snapshot,
    keys?: StorageKeyManager,
    cursorKeyring?: CursorKeyring | undefined,
    parentResources?: ResourceScope | undefined,
    limits?: ResourceLimits,
    operationSignal?: AbortSignal | undefined,
    onPublication?: (() => void) | undefined,
    assertAccessScope?: (() => void) | undefined,
    runtimeHooks?: {
      readonly queryPlanning?: QueryPlanningService;
      readonly requestStatistics?: (collection: string) => void;
      readonly observeMutation?: (metric: keyof MutationMetrics, amount: number) => void;
      readonly observeConcurrency?: ConcurrencyObserver;
      readonly onPublicationRejected?: () => void;
      readonly onLock?: (
        collection: string,
        ids: readonly PrimaryKeyValue[],
        options: LockOptions,
      ) => Promise<{
        identity: TransactionOwnership;
        snapshot: Snapshot;
        ids: readonly PrimaryKeyValue[];
      }>;
      readonly concurrency?: TransactionConcurrency;
      readonly transactionId?: string;
      readonly ownership?: TransactionOwnership;
      readonly cursorEncryption?: CursorKeyring;
      readonly clock?: () => Date;
      readonly onPendingCleanup?: (promise: Promise<unknown>) => void;
      readonly onCleanupFailure?: (error: unknown) => void;
    },
  );
  get expectedStorageVersion(): string | null;
  get hasChanges(): boolean;
  get state(): TransactionState;
  get hasPendingReads(): boolean;
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, data: Uint8Array): void;
  delete(key: string): void;
  defineCollection(definition: CollectionDefinition): void;
  defineCollections(definitions: readonly CollectionDefinition[]): void;
  getCollectionDefinitions(): readonly CollectionDefinition[];
  alterCollection(name: string, definition: CollectionDefinition): void;
  dropCollection(name: string): void;
  getMetadata(namespace: string): Promise<Uint8Array | null>;
  putMetadata(namespace: string, data: Uint8Array): void;
  scanCollection(collection: string): AsyncIterable<QueryRow>;
  addIndex(collection: string, index: SecondaryIndexDefinition): void;
  removeIndex(collection: string, indexName: string): void;
  getDocument(collection: string, id: PrimaryKeyValue): Promise<DocumentRecord | null>;
  static selectProtected(
    input: LogicalQuery,
    queryOptions: QueryExecutorOptions,
    page: boolean,
    runtime: {
      options: LockOptions;
      limits: ResourceLimits;
      signal: AbortSignal;
      discover: (query: LogicalQuery, options: QueryExecutorOptions) => AsyncIterable<QueryRow>;
      acquire: (collection: string, id: PrimaryKeyValue, options: LockOptions) => Promise<void>;
      acquireBatch?: (
        collection: string,
        ids: readonly PrimaryKeyValue[],
        options: LockOptions,
      ) => Promise<readonly PrimaryKeyValue[]>;
      initialize: (options: LockOptions) => Promise<void>;
      active: () => Transaction;
      resource: (collection: string, id: PrimaryKeyValue) => string;
      owns: (collection: string, id: PrimaryKeyValue) => boolean;
    },
  ): Promise<QueryPage>;
  lockRecord(collection: string, id: PrimaryKeyValue, options?: LockOptions): Promise<void>;
  createQueryContext(accessPolicy?: AccessPolicy, observePredicate?: boolean): QueryContext;
  query(query: LogicalQuery, options?: QueryExecutorOptions): AsyncIterable<QueryRow>;
  query(
    query: LogicalQuery,
    source: QueryOperator,
    options?: QueryExecutorOptions,
  ): AsyncIterable<QueryRow>;
  query(
    query: LogicalQuery,
    sourceOrOptions?: QueryOperator | QueryExecutorOptions,
    explicitOptions?: QueryExecutorOptions,
  ): AsyncIterable<QueryRow>;
  explain(query: LogicalQuery): Promise<ExplainResult>;
  aggregate(query: AggregateQuery, options?: QueryExecutorOptions): AsyncIterable<RelationalRow>;
  aggregateAll(
    query: AggregateQuery,
    options?: QueryExecutorOptions,
  ): Promise<readonly RelationalRow[]>;
  queryPage(query: LogicalQuery, options?: QueryExecutorOptions): Promise<QueryPage>;
  queryPage(
    query: LogicalQuery,
    source: QueryOperator,
    options?: QueryExecutorOptions,
  ): Promise<QueryPage>;
  queryPage(
    query: LogicalQuery,
    sourceOrOptions?: QueryOperator | QueryExecutorOptions,
    explicitOptions?: QueryExecutorOptions,
  ): Promise<QueryPage>;
  explainMutation(
    collection: string,
    predicate: QueryPredicate,
    operation?: "update" | "delete",
    lock?: LockOptions,
  ): import("packages/core/src/mutations/mutation-explain").MutationExplainResult;
  updateOne(
    collection: string,
    predicate: QueryPredicate,
    changes: DocumentRecord,
    options?: MutationOptions,
  ): Promise<MutationResult>;
  updateMany(
    collection: string,
    predicate: QueryPredicate,
    changes: DocumentRecord,
    options?: MutationOptions,
  ): Promise<MutationResult>;
  deleteOne(
    collection: string,
    predicate: QueryPredicate,
    options?: MutationOptions,
  ): Promise<MutationResult>;
  deleteMany(
    collection: string,
    predicate: QueryPredicate,
    options?: MutationOptions,
  ): Promise<MutationResult>;
  updateBatch(
    collection: string,
    operations: BatchInput<BatchUpdate>,
    options?: BatchMutationOptions,
  ): Promise<MutationResult>;
  deleteBatch(
    collection: string,
    operations: BatchInput<BatchDelete>,
    options?: BatchMutationOptions,
  ): Promise<MutationResult>;
  updateByIds(
    collection: string,
    ids: BatchInput<PrimaryKeyValue>,
    changes: DocumentRecord,
    options?: BatchMutationOptions,
  ): Promise<MutationResult>;
  deleteByIds(
    collection: string,
    ids: BatchInput<PrimaryKeyValue>,
    options?: BatchMutationOptions,
  ): Promise<MutationResult>;
  insertDocument(collection: string, data: DocumentRecord): Promise<DocumentWriteResult>;
  updateDocument(
    collection: string,
    id: PrimaryKeyValue,
    changes: DocumentRecord,
  ): Promise<DocumentWriteResult>;
  upsertDocument(collection: string, data: DocumentRecord): Promise<DocumentWriteResult>;
  deleteDocument(collection: string, id: PrimaryKeyValue): Promise<void>;
  [SCHEMA_TRANSFORMATION](
    collection: string,
    id: PrimaryKeyValue,
    document: DocumentRecord,
  ): Promise<void>;
  prepareSequencesForCommit(): Promise<void>;
  captureTimestamp(): Date;
  get dataGeneration(): string;
  validateRebase(
    snapshot: Snapshot,
    advance?: boolean,
    additionalKey?: string | readonly string[],
  ): Promise<void>;
  recordConcurrencyEvent(metric: keyof ConcurrencyMetrics, amount?: number): void;
  drainLocks(): Promise<void>;
  prepareForCommit(): PreparedTransaction;
  waitForReads(): Promise<void>;
  beginPublication(): void;
  markCommitted(): void;
  markUnknown(): void;
  abort(): void;
  rejectPublication(retry?: boolean): void;
  close(): void;
  createMaterializationBudget<T>(): { add(value: T): void; close(): void };
}
```

## TransactionConcurrency

Application API. [Declaration](../../packages/core/src/concurrency/record-lock-manager.ts).

```ts
export enum TransactionConcurrency {
  OPTIMISTIC = "optimistic",
  PESSIMISTIC_WRITE = "pessimistic_write",
}
```

## TransactionConflictError

Engine/extension or supporting type. [Declaration](../../packages/core/src/errors/transaction-conflict.error.ts).

```ts
class TransactionConflictError extends Error {
  constructor(message?: string);
}
```

## TransactionState

Engine/extension or supporting type. [Declaration](../../packages/core/src/transactions/transaction.ts).

```ts
export type TransactionState =
  | "INITIALIZED"
  | "ACQUIRING_LOCK"
  | "ACTIVE"
  | "PREPARING"
  | "COMMITTING"
  | "COMMITTED"
  | "ABORTED"
  | "UNKNOWN";
```

## TransactionStateError

Engine/extension or supporting type. [Declaration](../../packages/core/src/errors/transaction-state.error.ts).

```ts
class TransactionStateError extends Error {
  constructor(message: string);
}
```

## TraversalOptions

Engine/extension or supporting type. [Declaration](../../packages/core/src/resources/traversal-budget.ts).

```ts
export interface TraversalOptions {
  readonly maxReferences?: number;
  readonly maxReads?: number;
  readonly maxReadBytes?: number;
  readonly maxWorkingBytes?: number;
  readonly maxObjectBytes?: number;
  readonly maxDurationMs?: number;
  readonly maxDepth?: number;
  readonly maxErrors?: number;
  readonly signal?: AbortSignal;
}
```

## Union

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class Union extends SetOperator {
  name: "Union";
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## UniqueIndexLookup

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/executor/operators/operators.ts).

```ts
class UniqueIndexLookup implements QueryOperator {
  name: "UniqueIndexLookup";
  ordering: OperatorOrdering;
  constructor(collection: string, index: string, values: readonly IndexScalar[]);
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}
```

## UniqueIndexViolationError

Engine/extension or supporting type. [Declaration](../../packages/core/src/indexes/secondary/secondary-index-manager.ts).

```ts
class UniqueIndexViolationError extends Error {
  constructor(collection: string, index: string);
}
```

## UpdateResult

Engine/extension or supporting type. [Declaration](../../packages/core/src/mutations/mutation.types.ts).

```ts
export type UpdateResult = MutationResult;
```

## validateCollection

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
function validateCollection(schema: CollectionDefinition, limits?: Readonly<ResourceLimits>): void;
```

## validateCollectionList

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
function validateCollectionList(definitions: readonly CollectionDefinition[]): void;
```

## validateConnectionName

Engine/extension or supporting type. [Declaration](../../packages/core/src/config.ts).

```ts
function validateConnectionName(name: string): string;
```

## validateDocument

Engine/extension or supporting type. [Declaration](../../packages/core/src/catalog/collection-schema-model.ts).

```ts
function validateDocument(
  schema: CollectionDefinition,
  document: DocumentRecord,
  limits?: Readonly<ResourceLimits>,
): DocumentRecord;
```

## validateGenerationRule

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/generated-value.ts).

```ts
function validateGenerationRule(rule: GenerationRule, limits?: Readonly<ResourceLimits>): void;
```

## validateJsonValue

Engine/extension or supporting type. [Declaration](../../packages/core/src/generation/generated-value.ts).

```ts
function validateJsonValue(
  value: unknown,
  limits?: Readonly<ResourceLimits>,
): asserts value is JsonValue;
```

## validateQuery

Engine/extension or supporting type. [Declaration](../../packages/core/src/query/validation/query-validator.ts).

```ts
function validateQuery(
  query: LogicalQuery,
  catalog: ReadonlyMap<string, CollectionDefinition>,
  limits?: { readonly maxPredicateDepth: number; readonly maxPredicateNodes: number },
): CollectionDefinition;
```

## verifyOfflineRecovery

Engine/extension or supporting type. [Declaration](../../packages/core/src/recovery/offline-recovery.ts).

```ts
function verifyOfflineRecovery(
  storage: StorageDriver,
  options?: Omit<DuraxisDatabaseOptions, "storage">,
  signal?: AbortSignal,
): Promise<void>;
```
