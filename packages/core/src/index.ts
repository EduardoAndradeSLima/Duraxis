export { DuraxisDatabase } from "./database/duraxis-database.js";

export type {
  DuraxisDatabaseOptions,
  DuraxisMetrics,
  EncryptionKeyInspectionOptions,
  EncryptionKeyReferenceReport,
  EncryptionKeyRotationResult,
} from "./database/duraxis-database.js";

export { Transaction } from "./transactions/transaction.js";

export type { TransactionState } from "./transactions/transaction.js";

export { TransactionConflictError } from "./errors/transaction-conflict.error.js";

export { TransactionStateError } from "./errors/transaction-state.error.js";

export { CommitOutcomeUnknownError } from "./errors/commit-outcome-unknown.error.js";

export {
  ForeignKeyViolationError,
  ReferencedRecordNotFoundError,
  ReferencedRecordRestrictedError,
  InvalidForeignKeyDefinitionError,
} from "./errors/foreign-key.error.js";

export { ForeignKeyManager } from "./relations/foreign-key-manager.js";

export { RecoveryManager } from "./recovery/recovery-manager.js";

export type { CommitStatus } from "./recovery/recovery-manager.js";

export { GarbageCollector } from "./gc/garbage-collector.js";

export type { GarbageCollectionOptions, GarbageCollectionReport } from "./gc/garbage-collector.js";

export { ManifestSnapshotReader } from "./snapshots/snapshot-reader.js";

export type { SnapshotReader } from "./snapshots/snapshot-reader.js";

export { ManifestReachabilityScanner } from "./gc/reachability-scanner.js";

export type { ReachabilityScanner } from "./gc/reachability-scanner.js";

export { BPlusTree } from "./indexes/bptree/bptree.js";

export type { BPlusTreeOptions } from "./indexes/bptree/bptree-node.js";

export { BPlusTreeNodeStore } from "./indexes/bptree/bptree-node-store.js";
export { BPlusTreeNodeCache } from "./indexes/bptree/bptree-node-cache.js";

export type {
  NodeId,
  IndexEntry,
  ScanOptions,
  ScanMetrics,
  BatchOperation,
  BPlusTreeNodeIO,
} from "./indexes/bptree/bptree-node.js";

export { BPlusTreeValidator } from "./indexes/bptree/bptree-validator.js";

export type { BPlusTreeValidationResult } from "./indexes/bptree/bptree-validator.js";

export { PrimaryIndex } from "./indexes/primary/primary-index.js";

export {
  SecondaryIndexManager,
  UniqueIndexViolationError,
  secondaryIndexBounds,
} from "./indexes/secondary/secondary-index-manager.js";

export type {
  SecondaryIndexScanOptions,
  SecondaryIndexEntry,
  SecondaryIndexLogicalRange,
} from "./indexes/secondary/secondary-index-manager.js";

export {
  encodeScalar,
  encodeCompositeKey,
  encodeIdentifier,
  encodeSecondaryKey,
  prefixSuccessor,
  prefixBounds,
  compositePrefixBounds,
  indexRangeBounds,
  compareBytes,
  compareIndexScalars,
} from "./indexes/index-key.js";

export type { IndexKeyPart, EncodedIndexBounds } from "./indexes/index-key.js";

export {
  validateCollection,
  validateCollectionList,
  normalizeCollection,
  validateDocument,
  indexFields,
  fieldDefinition,
  recordKey,
  parseRecordKey,
  indexId,
  encodeDocument,
  indexedValue,
} from "./catalog/collection-schema-model.js";

export type {
  IndexScalar,
  FieldType,
  FieldDefinition,
  FieldEncryptionOptions,
  EncryptedValueMetadata,
  IndexOrder,
  IndexFieldDefinition,
  SecondaryIndexDefinition,
  CollectionDefinition,
  DocumentRecord,
  ReferentialAction,
  ForeignKeyDefinition,
} from "./catalog/collection-schema-model.js";

export type { CollectionRow } from "./database/duraxis-database.js";

export { QueryContext } from "./query/context/query-context.js";
export type { QueryContextOptions, QueryMetrics } from "./query/context/query-context.js";
export { validateQuery } from "./query/validation/query-validator.js";
export { encodeQueryCursor, decodeQueryCursor } from "./query/model/cursor.js";

export type {
  LogicalQuery,
  LogicalJoin,
  QueryPredicate,
  QueryOrder,
  ComparisonOperator,
  LogicalIndexRange,
  AccessPath,
} from "./query/model/query.js";

export { QueryExecutor } from "./query/executor/query-executor.js";
export type { QueryPage, QueryExecutorOptions } from "./query/executor/query-executor.js";
export { evaluatePredicate, compareRows } from "./query/executor/predicate.js";
export type { QueryRow } from "./query/executor/predicate.js";
export { BatchedIndexJoin, JoinedRoots } from "./query/executor/operators/batched-index-join.js";

export {
  EmptyResult,
  PrimaryMultiLookup,
  PrimaryRangeScan,
  SecondaryMultiLookup,
  PrimaryLookup,
  UniqueIndexLookup,
  SecondaryIndexScan,
  SecondaryIndexRangeScan,
  CollectionScan,
  Filter,
  Sort,
  Limit,
  Projection,
  Union,
  Intersection,
  Difference,
  QueryMemoryLimitError,
} from "./query/executor/operators/operators.js";

export type {
  QueryOperator,
  OperatorOrdering,
  SortSpillStore,
  SecondaryRange,
} from "./query/executor/operators/operators.js";

export { ReferenceQueryExecutor } from "./query/testing/reference-query-executor.js";

export { PredicateAnalyzer } from "./query/planner/predicate-analyzer.js";
export type { FieldConstraint, PredicateAnalysis } from "./query/planner/predicate-analyzer.js";
export { AccessPathEnumerator } from "./query/planner/access-path-enumerator.js";
export type { AccessCandidate } from "./query/planner/access-path-enumerator.js";
export { RuleBasedPlanner } from "./query/planner/rule-based-planner.js";
export { CostBasedPlanner } from "./query/planner/cost-based-planner.js";
export type {
  OptimizerDiagnostics,
  CandidateDiagnostic,
} from "./query/planner/cost-based-planner.js";
export type { QueryPlanner, PlanningContext } from "./query/planner/query-planner.js";
export { planningContext } from "./query/planner/query-planner.js";
export {
  STORAGE_COST_PROFILES,
  resolveOptimizerOptions,
} from "./query/planner/optimizer-options.js";
export type {
  OptimizerOptions,
  ResolvedOptimizerOptions,
  OptimizerStrategy,
  OptimizationObjective,
  OptimizerProfile,
  StorageCostProfile,
} from "./query/planner/optimizer-options.js";
export {
  PHYSICAL_COMPOSITION_CATALOG,
  physicalCompositionMaturity,
} from "./physical/configuration-model.js";
export type {
  ConfigurationMaturity,
  BuiltInCodecName,
  PhysicalCompositionCatalogEntry,
  PhysicalCompositionMaturity,
  PhysicalCompositionMaturityInput,
  PhysicalPolicyProfile,
  EffectivePhysicalConfiguration,
  PhysicalEngineName,
  PhysicalDriverName,
} from "./physical/configuration-model.js";
export { estimatePlanCost } from "./query/planner/cost-model.js";
export type { PlanCost, MaterializationStrategy } from "./query/planner/cost-model.js";
export { StatisticsCatalog } from "./query/statistics/statistics-catalog.js";
export { estimateSelectivity } from "./query/statistics/selectivity-estimator.js";
export type {
  CollectionStatistics,
  FieldStatistics,
  IndexStatistics,
  AnalyzeOptions,
} from "./query/statistics/statistics.types.js";
export { PlanCompiler } from "./query/planner/plan-compiler.js";
export { explainPhysicalPlan } from "./query/planner/explain.js";
export type {
  PhysicalAccess,
  PhysicalPlan,
  PhysicalJoin,
  ExplainResult,
  ExecutionOperatorDescription,
} from "./query/planner/physical-plan.js";
export {
  ResourceScope,
  ResourceExhaustedError,
  OperationCancelledError,
  DEFAULT_RESOURCE_LIMITS,
  resourceLimits,
  estimateBytes,
  materialize,
} from "./resources/resource-manager.js";
export type {
  ResourceLimits,
  ResourceAmounts,
  ResourceReservation,
  Resource,
} from "./resources/resource-manager.js";

export type { CursorKeyring } from "./query/model/cursor.js";

export {
  defineDuraxisConfig,
  isDuraxisConfiguration,
  selectDuraxisConnection,
  normalizeDuraxisConnection,
  duraxisDriverContext,
  validateConnectionName,
  createDatabase,
} from "./config.js";

export type {
  DuraxisConfiguration,
  DuraxisConnectionOptions,
  DuraxisConnectionsOptions,
  DuraxisDriverContext,
  EntityDiscoveryOptions,
  ConfigEntity,
} from "./config.js";

export { PrimaryKeyCodec } from "./generation/primary-key.js";
export type { PrimaryKeyValue, PrimaryKeyType } from "./generation/primary-key.js";
export type { DocumentWriteResult } from "./transactions/transaction.js";
export type {
  DefaultValue,
  DefaultExpression,
  GeneratedStrategy,
} from "./generation/generated-value.js";
export { primaryColumn, primaryType } from "./catalog/collection-schema-model.js";

export { primaryIdentity, decodePrimaryIdentity } from "./generation/primary-key.js";

export {
  cloneDefaultValue,
  captureDocumentInput,
  cloneGenerationRule,
  normalizeColumnValue,
  validateJsonValue,
  validateGenerationRule,
} from "./generation/generated-value.js";

export { SCHEMA_TRANSFORMATION } from "./transactions/transaction.js";

export { RecordLockManager, TransactionConcurrency } from "./concurrency/record-lock-manager.js";
export type { LockOptions, ConcurrencyMetrics } from "./concurrency/record-lock-manager.js";

export {
  LockUnavailableError,
  DeadlockPreventionError,
  LockOwnershipLostError,
} from "./concurrency/record-lock-manager.js";

export * from "./mutations/mutation.types.js";
export { IndexRequiredError } from "./query/planner/access-policy.js";
export type { AccessPolicy } from "./query/model/query.js";

export type { MutationMetrics } from "./mutations/mutation-metrics.js";

export { explainMutationPlan } from "./mutations/mutation-explain.js";
export type { MutationExplainResult } from "./mutations/mutation-explain.js";

export type { JsonValue } from "./generation/generated-value.js";

export { iterateBatch } from "./mutations/mutation-batch.js";

export type { TraversalOptions } from "./resources/traversal-budget.js";

export type { HistoryPageOptions, HistoryPage } from "./recovery/recovery-manager.js";

export type {
  AggregateQuery,
  RelationalRow,
  RelationalExpression,
  RelationalSelection,
  AggregateFunction,
} from "./query/model/relational.js";

export { verifyOfflineRecovery } from "./recovery/offline-recovery.js";

export { decodeDocument } from "./physical/codecs/json/json-codec.js";
