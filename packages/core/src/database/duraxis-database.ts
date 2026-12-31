import { createPhysicalStorage } from "../physical/composition/physical-storage-factory.js";
import { materializationCost } from "../query/planner/materialization-cost.js";
import type { AggregateQuery, RelationalRow } from "../query/model/relational.js";
import {
  captureCursorKeyring,
  decodeInspectionCursor,
  encodeInspectionCursor,
} from "../query/model/cursor.js";
import type { HistoryPageOptions, HistoryPage } from "../recovery/recovery-manager.js";
import { publishControlHead } from "../commit/publish-control-head.js";
import { TraversalBudget, type TraversalOptions } from "../resources/traversal-budget.js";
import { OutcomeTable } from "../recovery/outcome-table.js";
import { cloneDefaultValue, captureDocumentInput } from "../generation/generated-value.js";
import { isDeepStrictEqual } from "node:util";
import { BPlusTreeNodeCache } from "../indexes/bptree/bptree-node-cache.js";
import { explainMutationPlan } from "../mutations/mutation-explain.js";
import { createMutationMetrics, type MutationMetrics } from "../mutations/mutation-metrics.js";
import {
  RecordLockManager,
  createConcurrencyMetrics,
  type ConcurrencyMetrics,
  type ConcurrencyObserver,
  LockUnavailableError,
  assertLockOptions,
  TransactionConcurrency,
  type LockOptions,
  TransactionOwnership,
} from "../concurrency/record-lock-manager.js";

import {
  PrimaryKeyCodec,
  primaryIdentity,
  decodePrimaryIdentity,
  type PrimaryKeyValue,
} from "../generation/primary-key.js";
import type { CursorKeyring } from "../query/model/cursor.js";
import { storageCoordination } from "../gc/storage-coordination.js";
import { OperationOwner } from "../resources/operation-owner.js";
import { OperationCancelledError, ResourceExhaustedError } from "../resources/resource-manager.js";
import {
  databaseScope,
  resourceLimits,
  materialize,
  estimateBytes,
  type ResourceLimits,
  type ResourceReservation,
  type ResourceScope,
} from "../resources/resource-manager.js";
import { StorageError, type StorageDriver } from "@duraxis/storage";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import type { QueryPredicate } from "../query/model/query.js";

import {
  emptyManifest,
  type Manifest,
  type PhysicalMigrationProgress,
  type Snapshot,
} from "../commit/metadata-models.js";

import { CommitCoordinator } from "../commit/commit-coordinator.js";
import {
  Transaction,
  TransactionState,
  TRANSACTION_COMMIT_STORAGE,
  PHYSICAL_REWRITE,
  ROTATE_FIELD_KEY,
  PHYSICAL_IMPORT,
  PHYSICAL_IMPORT_SEQUENCES,
  PHYSICAL_REORGANIZATION,
  PHYSICAL_RECORD_POLICY,
  PHYSICAL_MAINTENANCE,
} from "../transactions/transaction.js";
import type { PhysicalStorageContext } from "../physical/contracts/physical-storage-context.js";
import { builtInStorageDriverName } from "@duraxis/storage/internal/driver-provenance";
import { physicalCodecProvenance } from "../physical/composition/physical-storage-factory.js";
import type { AdaptivePhysicalMaintenanceOptions } from "../physical/physical-storage-options.js";
import {
  describePhysicalConfiguration,
  type EffectivePhysicalConfiguration,
} from "../physical/configuration-model.js";
import { RecoveryManager } from "../recovery/recovery-manager.js";
import { snapshotRecordOptions, type SnapshotReader } from "../snapshots/snapshot-reader.js";

import {
  GarbageCollector,
  type GarbageCollectionOptions,
  type GarbageCollectionReport,
} from "../gc/garbage-collector.js";

import { ManifestReachabilityScanner } from "../gc/reachability-scanner.js";
import { PrimaryIndex } from "../indexes/primary/primary-index.js";
import { BPlusTreeNodeStore } from "../indexes/bptree/bptree-node-store.js";
import { BPlusTree } from "../indexes/bptree/bptree.js";
import { BPlusTreeValidator } from "../indexes/bptree/bptree-validator.js";
import { IndexConsistencyChecker } from "../indexes/index-consistency-checker.js";
import { QueryContext } from "../query/context/query-context.js";

import {
  QueryExecutor,
  type QueryExecutorOptions,
  type QueryPage,
} from "../query/executor/query-executor.js";
import type { QueryOperator } from "../query/executor/operators/operators.js";
import type { LogicalQuery } from "../query/model/query.js";
import type { QueryRow } from "../query/executor/predicate.js";
import { RuleBasedPlanner } from "../query/planner/rule-based-planner.js";
import { QueryPlanningService } from "../query/planner/query-planning-service.js";
import type { OptimizerOptions } from "../query/planner/optimizer-options.js";
import { FieldEncryption } from "../security/field-encryption.js";
import {
  requireFieldKeys,
  encryptedFields,
  countFieldKeyReferences,
  rotateFieldKey,
  FieldMemory,
} from "../security/encrypted-document.js";
import { collectStatistics } from "../query/statistics/statistics-collector.js";
import type { AnalyzeOptions, CollectionStatistics } from "../query/statistics/statistics.types.js";
import { PlanCompiler } from "../query/planner/plan-compiler.js";
import { explainPhysicalPlan } from "../query/planner/explain.js";
import type { ExplainResult, PhysicalPlan } from "../query/planner/physical-plan.js";
import { TransactionConflictError } from "../errors/transaction-conflict.error.js";
import { CommitOutcomeUnknownError } from "../errors/commit-outcome-unknown.error.js";

import {
  normalizeCollection,
  collectionSchemaSignature,
  parseRecordKey,
  recordKey,
  primaryColumn,
  primaryType,
  type CollectionDefinition,
  type SecondaryIndexDefinition,
  type DocumentRecord,
  type IndexScalar,
} from "../catalog/collection-schema-model.js";
import { MutationOptions } from "../mutations/mutation.types.js";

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
  | { readonly complete: true; readonly continuation: null }
  | { readonly complete: false; readonly continuation: string }
);

/** @experimental Resume with the continuation from the last successful batch. */
export interface EncryptionKeyInspectionOptions extends Omit<
  TraversalOptions,
  "maxErrors" | "maxDepth"
> {
  /** Maximum primary entries consumed, including skipped entries. Omit for a full scan. */
  readonly maxRecords?: number;
  readonly continuation?: string;
}

/** @experimental Counts rewritten fields in this call. Only a completed verification reports dependencies. */
export type EncryptionKeyRotationResult = { readonly rotatedFields: number } & (
  | { readonly complete: false; readonly continuation: string; readonly references: null }
  | {
      readonly complete: true;
      readonly continuation: null;
      readonly references: Extract<EncryptionKeyReferenceReport, { complete: true }>;
    }
);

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
  readonly transactions?: LockOptions & { concurrency?: TransactionConcurrency };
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

export interface CollectionRow {
  readonly id: PrimaryKeyValue;
  readonly document: DocumentRecord;
}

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

interface ResolvedPhysicalMaintenanceOptions {
  readonly mode: "automatic";
  readonly minimumSamples: number;
  readonly minIntervalMs: number;
  readonly maxBatchRecords: number;
  readonly maxBatchEntries: number;
  readonly maxBatchBytes: number;
  readonly maxWorkingBytes: number;
  readonly horizonOperations: number;
  readonly expectedRecordReadsPerRecord: number;
  readonly horizonMonths: number;
}

function resolvePhysicalMaintenanceOptions(
  input: AdaptivePhysicalMaintenanceOptions | undefined,
): ResolvedPhysicalMaintenanceOptions | undefined {
  if (input === undefined || input.mode === "manual") return undefined;
  if (input.mode !== "automatic") throw new TypeError("Invalid APSE maintenance mode");
  const value = {
    mode: "automatic" as const,
    minimumSamples: input.minimumSamples ?? 128,
    minIntervalMs: input.minIntervalMs ?? 60_000,
    maxBatchRecords: input.maxBatchRecords ?? 32,
    maxBatchEntries: input.maxBatchEntries ?? 10_000,
    maxBatchBytes: input.maxBatchBytes ?? 4 * 1024 * 1024,
    maxWorkingBytes: input.maxWorkingBytes ?? 16 * 1024 * 1024,
    horizonOperations: input.horizonOperations ?? 100_000,
    expectedRecordReadsPerRecord: input.expectedRecordReadsPerRecord ?? 0,
    horizonMonths: input.horizonMonths ?? 1,
  };
  if (
    !Number.isSafeInteger(value.minimumSamples) ||
    value.minimumSamples < 32 ||
    value.minimumSamples > 4096 ||
    !Number.isSafeInteger(value.minIntervalMs) ||
    value.minIntervalMs < 1 ||
    !Number.isSafeInteger(value.maxBatchRecords) ||
    value.maxBatchRecords < 1 ||
    value.maxBatchRecords > 10_000 ||
    !Number.isSafeInteger(value.maxBatchEntries) ||
    value.maxBatchEntries < 1 ||
    value.maxBatchEntries > 100_000 ||
    !Number.isSafeInteger(value.maxBatchBytes) ||
    value.maxBatchBytes < 1 ||
    value.maxBatchBytes > 64 * 1024 * 1024 ||
    !Number.isSafeInteger(value.maxWorkingBytes) ||
    value.maxWorkingBytes < value.maxBatchBytes * 4 ||
    !Number.isSafeInteger(value.horizonOperations) ||
    value.horizonOperations < 32 ||
    !Number.isSafeInteger(value.expectedRecordReadsPerRecord) ||
    value.expectedRecordReadsPerRecord < 0 ||
    !Number.isFinite(value.horizonMonths) ||
    value.horizonMonths < 0
  )
    throw new RangeError("Invalid automatic APSE maintenance budgets or horizon");
  return Object.freeze(value);
}

function immutableCollection(definition: CollectionDefinition): CollectionDefinition {
  const normalized = normalizeCollection(definition);

  const fields = normalized.fields
    ? Object.freeze(
        Object.fromEntries(
          Object.entries(normalized.fields).map(([name, field]) => [
            name,
            Object.freeze({
              ...field,
              ...(field.default && typeof field.default === "object"
                ? { default: cloneDefaultValue(field.default) }
                : {}),
              ...(field.onUpdate ? { onUpdate: Object.freeze({ ...field.onUpdate }) } : {}),
            }),
          ]),
        ),
      )
    : undefined;

  const indexes = Object.freeze(
    normalized.indexes.map((index) =>
      Object.freeze({
        ...index,
        fields: Object.freeze((index.fields ?? []).map((field) => Object.freeze({ ...field }))),
      }),
    ),
  );

  const foreignKeys = Object.freeze(
    (normalized.foreignKeys ?? []).map((foreignKey) =>
      Object.freeze({
        ...foreignKey,
        references: Object.freeze({ ...foreignKey.references }),
      }),
    ),
  );

  return Object.freeze({
    ...normalized,
    ...(fields == null ? {} : { fields }),
    indexes,
    ...(foreignKeys.length == 0 ? {} : { foreignKeys }),
  });
}

export class DuraxisDatabase {
  readonly #fieldEncryption?: FieldEncryption;
  private readonly options: Omit<DuraxisDatabaseOptions, "encryption">;
  private statisticsLoaded = false;
  private statisticsLoading?: Promise<void>;
  private readonly analysisTasks = new Map<string, Promise<CollectionStatistics>>();
  private readonly statisticsQueue = new Set<string>();
  private readonly statisticsAttempts = new Map<string, number>();
  private readonly maintenanceCancellation = new AbortController();
  private maintenanceTask?: Promise<void>;
  private physicalMaintenanceActive?: AbortController;
  private physicalMaintenancePaused = false;
  private physicalMaintenanceQueue = new Set<string>();
  private physicalMaintenanceTimer?: ReturnType<typeof setTimeout>;
  private physicalMaintenanceLastBatchAt = 0;
  private readonly physicalMaintenanceAttempts = new Map<string, number>();
  private readonly physicalMaintenanceState: {
    state: "disabled" | "idle" | "queued" | "running" | "paused";
    activeTask: string | null;
    completedBatches: number;
    lastBatchAt: number | null;
    lastDecision: unknown;
    lastFailure: string | null;
  } = {
    state: "disabled",
    activeTask: null,
    completedBatches: 0,
    lastBatchAt: null,
    lastDecision: null,
    lastFailure: null,
  };
  private readonly automaticPhysicalMaintenance?: ResolvedPhysicalMaintenanceOptions;
  private pendingStatisticsPersistence = false;
  private statisticsPersistenceRetryAt = 0;
  private readonly maintenanceReservation;
  private statisticsFailure?: string;
  private readonly concurrencyMetrics = createConcurrencyMetrics();
  private readonly lazyCancellations = new Set<AbortController>();
  public readonly resourceLimits: Readonly<ResourceLimits>;
  public readonly resources: ResourceScope;
  private readonly cursorEncryption: CursorKeyring;
  private readonly accessScope?: DuraxisDatabaseOptions["accessScope"];
  private readonly storage: StorageDriver;
  private readonly keys: PhysicalStorageContext;
  private readonly planner = new RuleBasedPlanner();
  private readonly queryPlanning: QueryPlanningService;
  private readonly planCompiler = new PlanCompiler();
  private readonly metrics = {
    statisticsRefreshes: 0,
    statisticsRefreshFailures: 0,
    statisticsMaintenanceMs: 0,
    mutations: createMutationMetrics(),
    transactionsStarted: 0,
    transactionsCommitted: 0,
    transactionConflicts: 0,
    commitOutcomesUnknown: 0,
    commitDurationMs: 0,
    queries: 0,
    queryDurationMs: 0,
    garbageCollections: 0,
    garbageCollectionDurationMs: 0,
  };

  private readonly active = new Set<Snapshot>();
  private readonly owners = new Map<Snapshot, OperationOwner>();
  private readonly operations = new Set<OperationOwner>();
  private closePromise?: Promise<void>;
  private readonly cleanupFailures: unknown[] = [];
  private readonly outcomes = new Map<
    string,
    { status: "COMMITTED" | "NOT_COMMITTED"; expires: number }
  >();

  private readonly drainWaiters = new Set<() => void>();
  private maintenance = false;
  private pendingSnapshotAcquisitions = 0;
  private closed = false;

  public constructor(options: DuraxisDatabaseOptions) {
    if (options.recordFormat !== undefined && !["json", "segmented"].includes(options.recordFormat))
      throw new TypeError("Invalid record format");
    if ("cursorSigningKey" in options)
      throw new TypeError("Unsupported beta cursor configuration; use cursorEncryption");

    if (options.storage.capabilities?.boundedReads !== true)
      throw new Error(
        "Core requires a storage driver with verified bounded-read support; update the driver contract",
      );

    const { encryption, ...databaseOptions } = options;
    this.options = Object.freeze({
      ...databaseOptions,
      ...(options.transactions ? { transactions: Object.freeze({ ...options.transactions }) } : {}),
    });

    this.resourceLimits = resourceLimits(options.resources);
    this.automaticPhysicalMaintenance = resolvePhysicalMaintenanceOptions(
      options.physicalStorage?.strategy === "adaptive"
        ? options.physicalStorage.maintenance
        : undefined,
    );
    if (this.automaticPhysicalMaintenance) this.physicalMaintenanceState.state = "idle";
    this.resources = databaseScope(this.resourceLimits);
    this.queryPlanning = new QueryPlanningService(
      options.optimizer,
      this.resources,
      options.storage.capabilities?.costProfile,
      () => this.keys.physical.metadata,
    );
    this.maintenanceReservation = this.resources.reserve({
      workingBytes: this.queryPlanning.options.statistics.autoAnalyze ? 65536 : 0,
    });

    this.accessScope = options.accessScope ? Object.freeze({ ...options.accessScope }) : undefined;

    if (
      this.accessScope &&
      (!options.namespace ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(this.accessScope.tenant) ||
        typeof this.accessScope.currentTenant != "function")
    )
      throw new Error("Tenant scope requires an explicit namespace and trusted tenant resolver");

    this.cursorEncryption = captureCursorKeyring(
      options.cursorEncryption ?? {
        activeKeyId: "default",
        keys: { default: randomBytes(32) },
      },
    );

    this.storage = options.storage;
    this.keys = createPhysicalStorage(databaseOptions, this.resources);
    if (encryption !== undefined)
      this.#fieldEncryption = new FieldEncryption(
        encryption?.keys,
        this.keys.namespace,
        encryption?.activeKeyId,
      );

    if (this.storage.capabilities?.singleRuntime) {
      const coordination = storageCoordination(this.storage);
      if (coordination.runtimeOwned) {
        this.#fieldEncryption?.close();
        throw new Error("Storage already has an active database runtime");
      }
      coordination.runtimeOwned = true;
    }
  }

  public get namespace(): string {
    return this.keys.namespace;
  }

  /** Reports resolved physical choices and maturity without storage addresses or credentials. */
  public explainConfiguration(): EffectivePhysicalConfiguration {
    const requested = this.options.optimizer?.storageProfile,
      storageProfileName =
        typeof requested === "object"
          ? "custom"
          : requested === undefined || requested === "auto"
            ? (this.storage.capabilities?.costProfile ?? "disk")
            : requested;
    return describePhysicalConfiguration(
      this.keys.physical.codec,
      this.storage,
      this.options.physicalStorage,
      {
        codecProvenance: physicalCodecProvenance(this.keys),
        driverProvenance: builtInStorageDriverName(this.storage) ?? "custom",
        codecSource:
          this.options.physicalCodec !== undefined
            ? "The physical codec was explicitly selected."
            : this.options.recordFormat !== undefined
              ? `The CPSE compatibility option recordFormat=${this.options.recordFormat} selected the codec.`
              : `The ${this.options.physicalStorage?.strategy === "adaptive" ? "APSE Binary" : "CPSE JSON"} codec default is active.`,
      },
      {
        profile: this.queryPlanning.options.profile,
        strategy: this.queryPlanning.options.strategy,
        objective: this.queryPlanning.options.objective,
        storageProfileName,
        storageProfileFallback:
          (requested === undefined || requested === "auto") &&
          this.storage.capabilities?.costProfile === undefined,
      },
    );
  }

  public static forTenant(
    options: Omit<DuraxisDatabaseOptions, "namespace" | "accessScope"> & {
      readonly tenant: string;
      readonly currentTenant: () => string | undefined;
    },
  ): DuraxisDatabase {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(options.tenant)) throw new Error("Invalid tenant identifier");

    return new DuraxisDatabase({
      ...options,
      namespace: `tenants/${options.tenant}/v1`,
      accessScope: { tenant: options.tenant, currentTenant: options.currentTenant },
    });
  }

  private assertAccess(): void {
    if (this.accessScope && this.accessScope.currentTenant() !== this.accessScope.tenant)
      throw new Error("Missing or incorrect tenant access scope");
  }

  public async transaction<T>(
    callback: (tx: Transaction) => Promise<T> | T,
    options: LockOptions & { concurrency?: TransactionConcurrency } = {},
  ): Promise<T> {
    options = {
      ...this.options.transactions,
      ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)),
    };

    options.signal?.throwIfAborted();

    if (options.onLocked === "skip_locked")
      throw new Error("Unsupported lock contention policy outside selection");

    if (options.concurrency === TransactionConcurrency.PESSIMISTIC_WRITE) {
      assertLockOptions(options);
      return this.pessimisticTransaction(callback, options);
    }

    if (
      options.concurrency !== undefined &&
      options.concurrency !== TransactionConcurrency.OPTIMISTIC
    )
      throw new Error("Unsupported transaction concurrency");

    assertLockOptions(options);

    return this.executeTransaction(callback, undefined, undefined, options);
  }

  private async executeTransaction<T>(
    callback: (tx: Transaction) => Promise<T> | T,
    initialSnapshot?: Snapshot,
    ownership?: TransactionOwnership,
    transactionOptions: LockOptions = {},
    administrative = false,
  ): Promise<T> {
    this.assertAccess();

    if (!ownership) this.metrics.transactionsStarted++;

    const snapshot = await this.acquireSnapshot("transaction", initialSnapshot, administrative);
    const owner = this.owners.get(snapshot)!;

    const cancel = () => owner.cancel(transactionOptions.signal?.reason);

    transactionOptions.signal?.addEventListener("abort", cancel, { once: true });

    if (transactionOptions.signal?.aborted) cancel();

    const concurrency = this.ownershipMetrics();

    let tx: Transaction;
    let explicitLocks: RecordLockManager | undefined;

    let explicitIdentity: TransactionOwnership | undefined = ownership;

    let heartbeat: ReturnType<typeof setInterval> | undefined;

    let renewing: Promise<void> | undefined;

    try {
      await this.ensureStatisticsLoaded(snapshot);

      tx = new Transaction(
        owner.storage,
        snapshot,
        this.keys,
        this.cursorEncryption,
        owner.scope,
        this.resourceLimits,
        owner.signal,
        () => owner.protectPublication(),
        () => {
          this.assertAccess();
          owner.assertActive();
        },
        {
          queryPlanning: this.queryPlanning,
          requestStatistics: (collection) => {
            if (!tx?.isPhysicalMaintenanceCommit) this.requestStatistics(collection);
          },
          observeConcurrency: concurrency.record,
          observeMutation: (metric, amount) => {
            this.metrics.mutations[metric] += amount;
          },
          onPublicationRejected: () => owner.resumeAfterPublication(),
          transactionId: ownership?.ownerId,
          concurrency: ownership
            ? TransactionConcurrency.PESSIMISTIC_WRITE
            : TransactionConcurrency.OPTIMISTIC,
          ownership,
          onLock: async (collection, ids, lockOptions) => {
            explicitLocks ??= new RecordLockManager(
              owner.storage,
              this.keys,
              this.resourceLimits.maxStorageReadBytes,
              tx.resources,
              concurrency.record,
            );

            const acquired = await explicitLocks.acquireBatch(
              ids.map((id) => explicitLocks!.tables.resource(collection, id)),
              explicitIdentity,
              {
                ...transactionOptions,
                ...lockOptions,
                signal: AbortSignal.any([
                  owner.signal,
                  ...(lockOptions.signal ? [lockOptions.signal] : []),
                ]),
              },
              tx.id,
              true,
            );

            explicitIdentity = acquired.identity;

            if (!heartbeat) {
              heartbeat = setInterval(() => {
                if (!renewing)
                  renewing = Promise.resolve()
                    .then(() => {
                      this.assertAccess();
                      return explicitLocks!.renew(explicitIdentity!);
                    })
                    .catch((error) => owner.cancel(error))
                    .finally(() => {
                      renewing = undefined;
                    });
              }, 20000);

              heartbeat.unref();
            }

            return {
              ...acquired,
              ids: ids.filter((id) =>
                acquired.resources.includes(explicitLocks!.tables.resource(collection, id)),
              ),
            };
          },
          cursorEncryption: this.cursorEncryption,
          clock: this.options.clock,
          onPendingCleanup: (promise) => owner.holdCleanup(promise),
          onCleanupFailure: (error) => {
            if (this.cleanupFailures.length < 16)
              this.cleanupFailures.push(
                new Error("Deferred query cleanup failed; inspect storage health"),
              );
          },
        },
      );
    } catch (error) {
      transactionOptions.signal?.removeEventListener("abort", cancel);

      concurrency.finish(false);
      owner.finish();
      if (administrative && !owner.isDisposed) await owner.whenDisposed();

      throw error;
    }

    this.#fieldEncryption?.bind(tx);
    const abort = () => tx.close();
    owner.signal.addEventListener("abort", abort, { once: true });

    try {
      const work = Promise.resolve().then(() => callback(tx));
      // Administrative callbacks may access the driver outside the tracked transaction reads.
      if (administrative) owner.holdCleanup(work);
      const result = await owner.wait(work);
      if (heartbeat) clearInterval(heartbeat);
      await renewing;

      const started = performance.now();
      const commitStorage = tx[TRANSACTION_COMMIT_STORAGE]();

      const nodes = new BPlusTreeNodeCache(
        new BPlusTreeNodeStore(commitStorage, this.keys),
        256,
        Math.min(4 * 1024 * 1024, tx.limits.maxTransactionWorkingBytes),
        tx.resources,
        this.keys.physical.indexes,
      );

      try {
        const committed = await new CommitCoordinator(
          commitStorage,
          this.keys,
          this.storage,
          nodes,
        ).commit(tx);

        if (committed)
          this.queryPlanning.observeCommit(
            committed.baseGeneration,
            committed.generation,
            committed.writes,
            committed.changedCollections,
          );
        if (committed && !tx.isPhysicalMaintenanceCommit)
          for (const observation of tx.committedPhysicalWriteObservations())
            this.keys.physical.records.observeWrite?.(
              observation.collection,
              observation.bytes,
              observation.codecMs,
            );
        if (committed && !tx.isPhysicalMaintenanceCommit)
          for (const collection of committed.changedCollections)
            this.requestPhysicalMaintenance(collection);
      } finally {
        nodes.dispose();
        this.metrics.commitDurationMs += performance.now() - started;
      }

      this.rememberOutcome(tx.id, "COMMITTED");
      this.metrics.transactionsCommitted++;

      return result;
    } catch (error) {
      if (error instanceof TransactionConflictError) this.metrics.transactionConflicts++;
      if (error instanceof CommitOutcomeUnknownError) this.metrics.commitOutcomesUnknown++;

      if (!(error instanceof CommitOutcomeUnknownError))
        this.rememberOutcome(tx.id, "NOT_COMMITTED");

      tx.abort();
      throw error;
    } finally {
      if (heartbeat) clearInterval(heartbeat);

      await renewing;

      owner.signal.removeEventListener("abort", abort);
      transactionOptions.signal?.removeEventListener("abort", cancel);

      let released = tx.state === "COMMITTED";

      try {
        await tx.drainLocks();

        const identity = explicitIdentity ?? explicitLocks?.pendingOwnership;

        if (identity && tx.state !== "COMMITTED" && tx.state !== "UNKNOWN") {
          explicitLocks?.dispose();

          const cleanup = new RecordLockManager(
            this.storage,
            this.keys,
            this.resourceLimits.maxStorageReadBytes,
            undefined,
            concurrency.record,
          );

          try {
            await cleanup.rollback(identity);
            released = true;
          } finally {
            cleanup.dispose();
          }
        }
      } finally {
        explicitLocks?.dispose();
        concurrency.finish(released);
        this.releaseSnapshot(snapshot, tx);
        if (administrative && !owner.isDisposed) await owner.whenDisposed();
      }
    }
  }

  private async pessimisticTransaction<T>(
    callback: (tx: Transaction) => Promise<T> | T,
    options: LockOptions,
  ): Promise<T> {
    this.assertAccess();

    if (this.closed || this.maintenance) throw new Error("Database is not accepting transactions");

    const shared = storageCoordination(this.storage);

    if (shared.maintenance) throw new Error("Database is in exclusive maintenance mode");

    if (this.lazyCancellations.size >= this.resourceLimits.maxConcurrentTransactions)
      throw new Error("Concurrent lazy transaction limit exceeded");

    this.metrics.transactionsStarted++;

    const physicalId = randomUUID();
    const admission = this.resources.reserve({
      workingBytes: 2048 + (options.ancestorTransactionIds?.length ?? 0) * 128,
    });

    const controlOwner = new OperationOwner(
      this.resources.child({ workingBytes: this.resourceLimits.maxTransactionWorkingBytes }),
      this.storage,
      Math.min(
        this.resourceLimits.maxTransactionDurationMs,
        this.resourceLimits.maxSnapshotLifetimeMs,
      ),
      () => {
        this.operations.delete(controlOwner);
        if (!this.operations.size && !this.lazyCancellations.size)
          for (const resolve of [...this.drainWaiters]) resolve();
      },
      this.resourceLimits.maxStorageReadBytes,
    );

    this.operations.add(controlOwner);

    const concurrency = this.ownershipMetrics();
    const locks = new RecordLockManager(
      controlOwner.storage,
      this.keys,
      this.resourceLimits.maxStorageReadBytes,
      controlOwner.scope,
      concurrency.record,
    );

    shared.active++;

    const resources = new Set<string>();
    const cancellation = new AbortController();

    this.lazyCancellations.add(cancellation);

    options = {
      ...options,
      signal: AbortSignal.any([
        cancellation.signal,
        controlOwner.signal,
        ...(options.signal ? [options.signal] : []),
      ]),
    };

    const cancelControl = () => controlOwner.cancel(options.signal?.reason);
    options.signal?.addEventListener("abort", cancelControl, { once: true });

    let terminalState: TransactionState | undefined;
    let acquiring = false;

    let identity: TransactionOwnership | undefined;

    let active: Transaction | undefined;
    let run: Promise<T> | undefined;

    let finish!: (value: T) => void;
    let fail!: (error: unknown) => void;

    let queue: Promise<unknown> = Promise.resolve();
    let pending = 0;

    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let renewing: Promise<void> | undefined;

    let abortCallback!: () => void;

    const cancelled = new Promise<never>((_resolve, reject) => {
      abortCallback = () => reject(options.signal?.reason ?? new Error("Transaction cancelled"));
      options.signal?.addEventListener("abort", abortCallback, { once: true });
    });

    let closed = false;

    const ensureLock = async (
      resource: string | null | readonly string[],
      protectedKey?: string | readonly string[],
      acquisitionOptions: LockOptions = options,
    ): Promise<readonly string[]> => {
      if (closed) throw new Error("Transaction context closed");

      this.assertAccess();
      options.signal?.throwIfAborted();

      const requested = typeof resource === "string" ? [resource] : (resource ?? []);

      if (
        resources.size + requested.filter((item) => !resources.has(item)).length >
        this.resourceLimits.maxTransactionLocks
      )
        throw new ResourceExhaustedError(
          "transactionLocks",
          this.resourceLimits.maxTransactionLocks,
        );

      let acquired: Awaited<ReturnType<RecordLockManager["acquire"]>>;

      try {
        acquiring = true;

        acquired = await locks.acquireBatch(
          requested,
          identity,
          acquisitionOptions,
          physicalId,
          true,
        );
      } catch (error) {
        acquiring = false;

        if (!(
          acquisitionOptions.onLocked === "skip_locked" && error instanceof LockUnavailableError
        ))
          cancellation.abort(error);

        throw error;
      }

      identity = acquired.identity;

      if (closed || options.signal?.aborted) throw new Error("Transaction context closed");

      if (!active) {
        let ready!: (tx: Transaction) => void;
        let rejectReady!: (error: unknown) => void;

        const initialized = new Promise<Transaction>((resolve, reject) => {
          ready = resolve;
          rejectReady = reject;
        });

        const result = new Promise<T>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        });

        void result.catch(() => {});

        run = this.executeTransaction(
          async (tx) => {
            ready(tx);
            return result;
          },
          acquired.snapshot,
          acquired.identity,
          { signal: options.signal },
        );

        void run.catch((error) => {
          rejectReady(error);
          cancellation.abort(error);
        });

        try {
          active = await initialized;
        } catch (error) {
          cancellation.abort(error);
          throw error;
        }

        heartbeat = setInterval(() => {
          if (!renewing && identity) {
            renewing = Promise.resolve()
              .then(() => {
                this.assertAccess();
                return locks.renew(identity!);
              })
              .catch((error) => cancellation.abort(error))
              .finally(() => {
                renewing = undefined;
              });
          }
        }, 20000);

        heartbeat.unref();
      } else if (acquired.resources.some((item) => !resources.has(item)))
        await active.validateRebase(
          acquired.snapshot,
          options.snapshotAdvancement ?? false,
          protectedKey,
        );

      acquiring = false;

      for (const item of acquired.resources)
        if (!resources.has(item)) {
          active!.resources.reserve({ workingBytes: item.length * 2 + 128 });
          resources.add(item);
        }

      return acquired.resources;
    };

    const enqueue = async <R>(action: () => Promise<R>): Promise<R> => {
      if (closed) return Promise.reject(new Error("Transaction context closed"));

      if (++pending > this.resourceLimits.maxQueuedOperations) {
        pending--;
        return Promise.reject(new Error("Pending lock request limit exceeded"));
      }

      const operation = queue.then(action);

      queue = operation.then(
        () => {},
        () => {},
      );

      try {
        return await operation;
      } finally {
        acquiring = false;
        pending--;
      }
    };

    const select = (query: LogicalQuery, queryOptions: QueryExecutorOptions = {}, page = false) =>
      Transaction.selectProtected(query, queryOptions, page, {
        options,
        limits: this.resourceLimits,
        signal: options.signal!,
        discover: (query, queryOptions) =>
          active ? active.query(query, queryOptions) : this.query(query, queryOptions),
        acquire: async (collection, id, lockOptions) => {
          await ensureLock(
            locks.tables.resource(collection, id),
            recordKey(collection, id),
            lockOptions,
          );
        },
        acquireBatch: async (collection, ids, lockOptions) => {
          const granted = new Set(
            await ensureLock(
              ids.map((id) => locks.tables.resource(collection, id)),
              ids.map((id) => recordKey(collection, id)),
              lockOptions,
            ),
          );
          return ids.filter((id) => granted.has(locks.tables.resource(collection, id)));
        },
        initialize: async (lockOptions) => {
          if (!active) await ensureLock(null, undefined, lockOptions);
        },
        active: () => active!,
        resource: (collection, id) => locks.tables.resource(collection, id),
        owns: (collection, id) => resources.has(locks.tables.resource(collection, id)),
      });

    const facade = new Proxy(Object.create(Transaction.prototype) as Transaction, {
      get: (_target, property) => {
        if (property === "then") return undefined;
        if (property === "signal") return options.signal;
        if (property === "id") return physicalId;

        if (property === "concurrency") return TransactionConcurrency.PESSIMISTIC_WRITE;

        if (property === "state")
          return terminalState ?? (acquiring ? "ACQUIRING_LOCK" : (active?.state ?? "INITIALIZED"));

        if (property === "getMetadata")
          return (namespace: string) =>
            enqueue(async () => {
              if (!active) await ensureLock(null);
              return active!.getMetadata(namespace);
            });

        if (property === "putMetadata")
          return (namespace: string, value: Uint8Array) => {
            if (closed || !active)
              throw new Error("Read metadata before staging metadata in a lazy transaction");
            this.assertAccess();
            options.signal?.throwIfAborted();
            active.putMetadata(namespace, value);
          };

        if (property === "lockRecord")
          return (collection: string, id: PrimaryKeyValue, lockOptions: LockOptions = {}) => {
            id = PrimaryKeyCodec.normalize(
              id instanceof Date ? "date" : typeof id === "number" ? "number" : "string",
              id,
            );

            const merged = {
              ...options,
              ...lockOptions,
              signal: AbortSignal.any([
                options.signal!,
                ...(lockOptions.signal ? [lockOptions.signal] : []),
              ]),
            };

            assertLockOptions(merged);

            if (merged.onLocked === "skip_locked")
              return Promise.reject(new Error("SKIP_LOCKED requires a selection"));

            return enqueue(async () => {
              await ensureLock(
                locks.tables.resource(collection, id),
                recordKey(collection, id),
                merged,
              );
            });
          };

        if (property === "explainMutation")
          return (
            collection: string,
            where: QueryPredicate,
            operation: "update" | "delete" = "update",
            lock?: LockOptions,
          ) =>
            enqueue(async () => {
              if (active) return active.explainMutation(collection, where, operation, lock);

              const explained = await this.explain({
                collection,
                where,
                accessPolicy: "require-index",
              });

              return explainMutationPlan(explained.plan, operation, true);
            });

        if (
          [
            "updateOne",
            "updateMany",
            "updateByIds",
            "updateBatch",
            "deleteOne",
            "deleteMany",
            "deleteByIds",
            "deleteBatch",
          ].includes(String(property))
        )
          return async (...original: readonly unknown[]) => {
            const args = [...original];

            const captured = ["updateOne", "updateMany", "updateByIds"].includes(String(property))
              ? captureDocumentInput(
                  args[2] as DocumentRecord,
                  active?.resources ?? controlOwner.scope,
                  this.resourceLimits,
                )
              : undefined;

            if (captured) args[2] = captured.document;

            try {
              return await enqueue(async () => {
                const predicate = args[1];
                if (
                  !active &&
                  ["updateOne", "updateMany", "deleteOne", "deleteMany"].includes(
                    String(property),
                  ) &&
                  typeof args[0] === "string" &&
                  predicate &&
                  typeof predicate === "object" &&
                  "type" in predicate &&
                  predicate.type === "comparison" &&
                  "field" in predicate &&
                  predicate.field === "$id" &&
                  "operator" in predicate &&
                  predicate.operator === "eq" &&
                  "value" in predicate &&
                  (typeof predicate.value === "string" ||
                    typeof predicate.value === "number" ||
                    predicate.value instanceof Date)
                ) {
                  const mutationOptions = args[String(property).startsWith("update") ? 3 : 2] as
                    MutationOptions | undefined;

                  const signal = AbortSignal.any([
                    options.signal!,
                    ...(mutationOptions?.signal ? [mutationOptions.signal] : []),
                    ...(mutationOptions?.lock?.signal ? [mutationOptions.lock.signal] : []),
                  ]);

                  await ensureLock(
                    [locks.tables.resource(args[0], predicate.value)],
                    [recordKey(args[0], predicate.value)],
                    { ...options, ...mutationOptions?.lock, signal },
                  );
                }

                if (!active) await ensureLock(null);

                const method: unknown = Reflect.get(active!, property);

                if (typeof method !== "function") throw new Error("Invalid mutation operation");

                return Reflect.apply(method, active!, args);
              });
            } finally {
              captured?.release();
            }
          };

        if (property === "insertDocument" || property === "upsertDocument")
          return async (collection: string, input: DocumentRecord) => {
            const captured = captureDocumentInput(
              input,
              active?.resources ?? controlOwner.scope,
              this.resourceLimits,
            );

            const data = captured.document;

            try {
              return await enqueue(async () => {
                const loaded = await locks.load();

                const schema = this.keys.physical.metadata
                  .manifestFromControlHead(loaded.head)
                  .catalog.get(collection);

                if (!schema) throw new Error(`Unknown collection: ${collection}`);

                const [primary] = primaryColumn(schema);

                const supplied = data[primary];

                if (supplied !== undefined) {
                  const id = PrimaryKeyCodec.normalize(primaryType(schema), supplied);

                  await ensureLock(
                    locks.tables.resource(collection, id),
                    recordKey(collection, id),
                  );
                } else if (!active) await ensureLock(null);

                const written = await active![property](collection, data);

                try {
                  await ensureLock(
                    locks.tables.resource(collection, written.id),
                    recordKey(collection, written.id),
                  );
                } catch (error) {
                  cancellation.abort(error);
                  throw error;
                }

                return written;
              });
            } finally {
              captured.release();
            }
          };

        if (property === "query" || property === "queryPage")
          return (query: LogicalQuery, queryOptions?: QueryExecutorOptions) => {
            if (this.isOperator(queryOptions)) {
              const error = new Error(
                "Explicit query operators are unavailable in pessimistic transactions",
              );

              if (property === "queryPage") return Promise.reject(error);

              throw error;
            }

            if (property === "queryPage") return enqueue(() => select(query, queryOptions, true));

            return (async function* () {
              const result = await enqueue(() => select(query, queryOptions));

              for (const row of result.rows) {
                if (closed) throw new Error("Transaction context closed");
                yield row;
              }
            })();
          };

        if (
          property !== "getDocument" &&
          property !== "updateDocument" &&
          property !== "deleteDocument"
        )
          throw new Error("Unsupported pessimistic transaction operation");

        return async (collection: string, id: PrimaryKeyValue, changes?: DocumentRecord) => {
          const captured =
            changes === undefined
              ? undefined
              : captureDocumentInput(
                  changes,
                  active?.resources ?? controlOwner.scope,
                  this.resourceLimits,
                );

          if (captured) changes = captured.document;

          try {
            if (closed) return Promise.reject(new Error("Transaction context closed"));

            try {
              id = PrimaryKeyCodec.normalize(
                id instanceof Date ? "date" : typeof id === "number" ? "number" : "string",
                id,
              );
            } catch (error) {
              return Promise.reject(error);
            }

            if (++pending > this.resourceLimits.maxQueuedOperations) {
              acquiring = false;
              pending--;
              return Promise.reject(new Error("Pending lock request limit exceeded"));
            }

            const operation = queue.then(async () => {
              if (closed) throw new Error("Transaction context closed");

              this.assertAccess();
              options.signal?.throwIfAborted();

              const resource = locks.tables.resource(collection, id);

              if (
                !resources.has(resource) &&
                resources.size >= this.resourceLimits.maxTransactionLocks
              )
                throw new ResourceExhaustedError(
                  "transactionLocks",
                  this.resourceLimits.maxTransactionLocks,
                );

              await ensureLock(resource, recordKey(collection, id));

              acquiring = false;

              if (property === "getDocument") return active!.getDocument(collection, id);

              return property === "updateDocument"
                ? active!.updateDocument(collection, id, changes!)
                : active!.deleteDocument(collection, id);
            });

            queue = operation.then(
              () => {},
              () => {},
            );

            try {
              return await operation;
            } finally {
              acquiring = false;
              pending--;
            }
          } finally {
            captured?.release();
          }
        };
      },
    });

    try {
      const value = await Promise.race([
        Promise.resolve().then(() => {
          options.signal?.throwIfAborted();
          this.assertAccess();
          if (this.closed) throw new Error("Database is closed");
          return callback(facade);
        }),
        cancelled,
      ]);

      if (heartbeat) clearInterval(heartbeat);

      await renewing;

      options.signal?.throwIfAborted();

      if (pending)
        throw new Error("Await all pessimistic operations before completing the transaction");

      if (run) {
        finish(value);
        await run;
      }

      if (!run) {
        this.rememberOutcome(physicalId, "COMMITTED");
        this.metrics.transactionsCommitted++;
      }

      terminalState = "COMMITTED";

      return value;
    } catch (error) {
      terminalState = active?.state === "UNKNOWN" ? "UNKNOWN" : "ABORTED";

      if (run) {
        fail(error);
        await run.catch(() => {});
      }

      throw error;
    } finally {
      closed = true;

      if (heartbeat) clearInterval(heartbeat);

      await renewing;

      options.signal?.removeEventListener("abort", abortCallback);

      cancellation.abort(new Error("Transaction context closed"));

      let released = active?.state === "COMMITTED";

      try {
        await queue;

        const cleanupIdentity = identity ?? locks.pendingOwnership;

        if (cleanupIdentity && active?.state !== "COMMITTED" && active?.state !== "UNKNOWN") {
          locks.dispose();

          const cleanup = new RecordLockManager(
            this.storage,
            this.keys,
            this.resourceLimits.maxStorageReadBytes,
            undefined,
            concurrency.record,
          );

          try {
            await cleanup.rollback(cleanupIdentity);
            released = true;
          } finally {
            cleanup.dispose();
          }
        }
      } finally {
        locks.dispose();
        concurrency.finish(released);

        options.signal?.removeEventListener("abort", cancelControl);

        controlOwner.finish();

        shared.active--;

        this.lazyCancellations.delete(cancellation);

        admission.release();

        if (!this.operations.size && !this.lazyCancellations.size)
          for (const resolve of [...this.drainWaiters]) resolve();
      }
    }
  }

  private ownershipMetrics() {
    let locks = 0,
      leases = 0,
      started: number | undefined,
      ended = false;

    const record: ConcurrencyObserver = (metric, amount = 1) => {
      this.concurrencyMetrics[metric] += amount;

      if (metric === "acquiredLocks") {
        locks += amount;
        this.concurrencyMetrics.activeLocks += amount;
      }

      if (metric === "activeLeases") {
        leases += amount;
        started ??= performance.now();
      }
    };

    return {
      record,
      finish: (released: boolean) => {
        if (ended) return;
        ended = true;

        this.concurrencyMetrics.activeLocks -= locks;
        this.concurrencyMetrics.activeLeases -= leases;

        if (released) this.concurrencyMetrics.releasedLocks += locks;

        if (started !== undefined)
          this.concurrencyMetrics.lockHoldMs += performance.now() - started;
      },
    };
  }

  private rememberOutcome(id: string, status: "COMMITTED" | "NOT_COMMITTED"): void {
    if (this.outcomes.size >= 1024) this.outcomes.delete(this.outcomes.keys().next().value!);
    this.outcomes.set(id, { status, expires: Date.now() + 24 * 60 * 60_000 });
  }

  public async resolveCommitOutcome(
    id: string,
  ): Promise<"COMMITTED" | "NOT_COMMITTED" | "UNKNOWN"> {
    this.assertAccess();

    const snapshot = await this.acquireSnapshot();
    const owner = this.owners.get(snapshot)!;

    const manager = new RecordLockManager(
      owner.storage,
      this.keys,
      this.resourceLimits.maxStorageReadBytes,
      owner.scope,
    );

    try {
      const { head } = await manager.load();

      const lease = await manager.tables.lease(head.leaseRoot, id);

      if (lease?.outcome === "committed") return "COMMITTED";
      if (lease?.outcome === "aborted") return "NOT_COMMITTED";
    } finally {
      manager.dispose();
      this.finishSnapshot(snapshot);
    }

    const retained = this.outcomes.get(id);

    if (retained && retained.expires > Date.now()) return retained.status;

    const status = await this.getCommitStatus(id);

    if (status === "committed") return "COMMITTED";
    if (status === "not_committed") return "NOT_COMMITTED";

    const receipt = await this.transaction(async (tx) => {
      const bytes = await tx.getMetadata("idempotency");

      if (!bytes) return false;

      const entries = this.keys.physical.metadata.decodeIdempotency(bytes) as Record<
        string,
        { id: string; expires: number }
      >;

      for (const key in entries) {
        const entry = entries[key]!;

        if (Object.hasOwn(entries, key) && entry.id == id && entry.expires > Date.now())
          return true;
      }

      return false;
    });

    if (receipt) return "COMMITTED";

    return "UNKNOWN";
  }

  public async transactionOnce<T>(
    operationId: string,
    callback: (tx: Transaction) => Promise<T> | T,
  ): Promise<{ readonly applied: boolean; readonly transactionId: string; readonly result?: T }> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(operationId))
      throw new Error("Invalid idempotency identifier");

    try {
      return await this.transaction(async (tx) => {
        const bytes = await tx.getMetadata("idempotency");

        const ledger = bytes
          ? (this.keys.physical.metadata.decodeIdempotency(bytes) as Record<
              string,
              { id: string; expires: number }
            >)
          : {};

        const existing = Object.hasOwn(ledger, operationId) ? ledger[operationId] : undefined;

        if (existing && existing.expires > Date.now())
          return { applied: false, transactionId: existing.id };

        const live = Object.fromEntries(
          Object.entries(ledger).filter(([, entry]) => entry.expires > Date.now()),
        );

        if (Object.keys(live).length >= 1024)
          throw new Error(
            "Idempotency retention capacity exceeded; wait for expiration or use a separate namespace",
          );

        const result = await callback(tx);

        Object.defineProperty(live, operationId, {
          value: { id: tx.id, expires: Date.now() + 24 * 60 * 60_000 },
          enumerable: true,
        });

        tx.putMetadata("idempotency", this.keys.physical.metadata.encodeIdempotency(live));

        return { applied: true, transactionId: tx.id, result };
      });
    } catch (error) {
      if (
        !(error instanceof TransactionConflictError) &&
        !(error instanceof CommitOutcomeUnknownError)
      )
        throw error;

      const receipt = await this.transaction(async (tx) => {
        const bytes = await tx.getMetadata("idempotency");

        if (!bytes) return undefined;

        const ledger = this.keys.physical.metadata.decodeIdempotency(bytes) as Record<
          string,
          { id: string; expires: number }
        >;

        return Object.hasOwn(ledger, operationId) && ledger[operationId]!.expires > Date.now()
          ? ledger[operationId]
          : undefined;
      });

      if (receipt) return { applied: false, transactionId: receipt.id };

      throw error;
    }
  }

  public async snapshot<T>(callback: (reader: SnapshotReader) => Promise<T> | T): Promise<T> {
    const snapshot = await this.acquireSnapshot();
    const owner = this.owners.get(snapshot)!;

    let tx: Transaction;

    try {
      tx = new Transaction(
        owner.storage,
        snapshot,
        this.keys,
        this.cursorEncryption,
        owner.scope,
        this.resourceLimits,
        owner.signal,
        () => owner.protectPublication(),
        () => {
          this.assertAccess();
          owner.assertActive();
        },
        {
          queryPlanning: this.queryPlanning,
          cursorEncryption: this.cursorEncryption,
          clock: this.options.clock,
          onPendingCleanup: (promise) => owner.holdCleanup(promise),
          onCleanupFailure: (error) => {
            if (this.cleanupFailures.length < 16)
              this.cleanupFailures.push(
                new Error("Deferred query cleanup failed; inspect storage health"),
              );
          },
        },
      );
    } catch (error) {
      owner.finish();
      throw error;
    }

    this.#fieldEncryption?.bind(tx);
    const abort = () => tx.close();

    owner.signal.addEventListener("abort", abort, { once: true });

    try {
      return await owner.wait(
        Promise.resolve().then(() =>
          callback({
            get: (key: string) => tx.get(key),
          }),
        ),
      );
    } finally {
      owner.signal.removeEventListener("abort", abort);
      this.releaseSnapshot(snapshot, tx);
    }
  }

  public async defineCollection(schema: CollectionDefinition): Promise<void> {
    await this.transaction(
      (tx) => {
        tx.defineCollection(schema);
      },
      { concurrency: TransactionConcurrency.OPTIMISTIC },
    );
  }

  public async defineCollections(schemas: readonly CollectionDefinition[]): Promise<void> {
    await this.transaction((tx) => tx.defineCollections(schemas), {
      concurrency: TransactionConcurrency.OPTIMISTIC,
    });
  }

  public async getCollectionDefinitions(): Promise<readonly CollectionDefinition[]> {
    const snapshot = await this.acquireSnapshot();

    try {
      return Object.freeze(
        [...snapshot.manifest.catalog.values()]
          .map((definition) => immutableCollection(definition))
          .sort((left, right) => left.name.localeCompare(right.name)),
      );
    } finally {
      this.finishSnapshot(snapshot);
    }
  }

  public async addIndex(collection: string, index: SecondaryIndexDefinition): Promise<void> {
    await this.transaction(
      (tx) => {
        tx.addIndex(collection, index);
      },
      { concurrency: TransactionConcurrency.OPTIMISTIC },
    );
  }

  public async removeIndex(collection: string, indexName: string): Promise<void> {
    await this.transaction((tx) => tx.removeIndex(collection, indexName), {
      concurrency: TransactionConcurrency.OPTIMISTIC,
    });
  }

  public query(query: LogicalQuery, options?: QueryExecutorOptions): AsyncIterable<QueryRow>;
  public query(
    query: LogicalQuery,
    source: QueryOperator,
    options?: QueryExecutorOptions,
  ): AsyncIterable<QueryRow>;
  public query(
    query: LogicalQuery,
    sourceOrOptions?: QueryOperator | QueryExecutorOptions,
    explicitOptions?: QueryExecutorOptions,
  ): AsyncIterable<QueryRow> {
    if (query.lock) throw new Error("Record locking requires a pessimistic transaction context");

    const database = this;

    const iterator = (async function* () {
      const started = performance.now();

      database.metrics.queries++;

      const snapshot = await database.acquireSnapshot("query");
      const context = database.queryContext(snapshot);

      context.bindCancellation(() => iterator.return(undefined));

      let unbindSignal = () => {};

      const options: QueryExecutorOptions | undefined = database.isOperator(sourceOrOptions)
        ? explicitOptions
        : sourceOrOptions;

      try {
        const explicit = database.isOperator(sourceOrOptions) ? sourceOrOptions : undefined;
        const options: QueryExecutorOptions | undefined = explicit
          ? explicitOptions
          : (sourceOrOptions as QueryExecutorOptions | undefined);

        unbindSignal = database.bindSignal(context, options?.signal);

        const source =
          explicit ??
          database.planCompiler.compile(
            database.queryPlanning.plan(query, context, { diagnostics: false }),
            context.catalog,
          );
        yield* new QueryExecutor(database.queryOptions(options)).execute(context, query, source);
        database.requestStatistics(query.collection);
      } finally {
        unbindSignal();
        database.metrics.queryDurationMs += performance.now() - started;
        context.close();
        database.finishSnapshot(snapshot);
        options?.onMetrics?.(Object.freeze({ ...context.metrics }));
      }
    })();

    return iterator;
  }

  public aggregate(
    query: AggregateQuery,
    options?: QueryExecutorOptions,
  ): AsyncIterable<RelationalRow> {
    if (!query?.relational) throw new Error("Aggregate queries require a relational selection");

    if (query.lock || query.cursor)
      throw new Error("Aggregate queries do not support locking or cursors");

    query = structuredClone(query);

    const database = this;

    const iterator = (async function* () {
      const started = performance.now();

      database.metrics.queries++;

      const snapshot = await database.acquireSnapshot("query");
      const context = database.queryContext(snapshot);

      context.bindCancellation(() => iterator.return(undefined));

      let unbindSignal = () => {};

      try {
        unbindSignal = database.bindSignal(context, options?.signal);

        const source = database.planCompiler.compile(
          database.queryPlanning.plan(query, context, { diagnostics: false }),
          context.catalog,
        );

        yield* new QueryExecutor(database.queryOptions(options)).aggregate(context, query, source);

        database.requestStatistics(query.collection);
      } finally {
        unbindSignal();

        database.metrics.queryDurationMs += performance.now() - started;
        context.close();
        database.finishSnapshot(snapshot);

        options?.onMetrics?.(Object.freeze({ ...context.metrics }));
      }
    })();

    return iterator;
  }

  public async aggregateAll(
    query: AggregateQuery,
    options?: QueryExecutorOptions,
  ): Promise<readonly RelationalRow[]> {
    const rows: RelationalRow[] = [];
    const budget = materialize<RelationalRow>(this.resources, this.resourceLimits);

    try {
      for await (const row of this.aggregate(query, options)) {
        budget.add(row);
        rows.push(row);
      }

      return rows;
    } finally {
      budget.close();
    }
  }

  public queryPage(query: LogicalQuery, options?: QueryExecutorOptions): Promise<QueryPage>;
  public queryPage(
    query: LogicalQuery,
    source: QueryOperator,
    options?: QueryExecutorOptions,
  ): Promise<QueryPage>;
  public async queryPage(
    query: LogicalQuery,
    sourceOrOptions?: QueryOperator | QueryExecutorOptions,
    explicitOptions?: QueryExecutorOptions,
  ): Promise<QueryPage> {
    if (query.lock) throw new Error("Record locking requires a pessimistic transaction context");

    const started = performance.now();

    this.metrics.queries++;

    const snapshot = await this.acquireSnapshot();
    const context = this.queryContext(snapshot);

    let unbindSignal = () => {};

    try {
      const explicit = this.isOperator(sourceOrOptions) ? sourceOrOptions : undefined;
      const options: QueryExecutorOptions | undefined = explicit
        ? explicitOptions
        : (sourceOrOptions as QueryExecutorOptions | undefined);

      unbindSignal = this.bindSignal(context, options?.signal);

      const source =
        explicit ??
        this.planCompiler.compile(
          this.queryPlanning.plan(query, context, { diagnostics: false }),
          context.catalog,
        );

      const result = await new QueryExecutor(this.queryOptions(options)).page(
        context,
        query,
        source,
      );

      this.requestStatistics(query.collection);

      return result;
    } finally {
      unbindSignal();
      this.metrics.queryDurationMs += performance.now() - started;
      context.close();
      this.finishSnapshot(snapshot);
    }
  }

  public async queryAll(
    query: LogicalQuery,
    options?: QueryExecutorOptions,
  ): Promise<readonly QueryRow[]> {
    const rows: QueryRow[] = [];
    const results = materialize<QueryRow>(this.resources, this.resourceLimits);

    try {
      for await (const row of this.query(query, options)) {
        results.add(row);
        rows.push(row);
      }

      return rows;
    } finally {
      results.close();
    }
  }

  public createMaterializationBudget<T>(limits: Readonly<ResourceLimits> = this.resourceLimits) {
    return materialize<T>(this.resources, limits as ResourceLimits);
  }

  public async explain(query: LogicalQuery): Promise<ExplainResult> {
    const snapshot = await this.acquireSnapshot();

    if (this.queryPlanning.options.strategy === "rule-based")
      try {
        return explainPhysicalPlan(
          this.planner.plan(query, snapshot.manifest.catalog, this.resourceLimits),
        );
      } finally {
        this.finishSnapshot(snapshot);
      }

    const context = this.queryContext(snapshot);

    try {
      const plan = this.queryPlanning.plan(query, context);

      return {
        ...explainPhysicalPlan(plan),
        ...(plan.optimizer ? { planningDurationMs: context.metrics.planningDurationMs } : {}),
      };
    } finally {
      context.close();
      this.finishSnapshot(snapshot);
    }
  }

  public setQueryStatistics(statistics: CollectionStatistics): void {
    this.assertAccess();
    if (this.closed) throw new Error("Database is closed");
    this.queryPlanning.setStatistics(statistics);
  }

  public async convertRecords(
    collection: string,
    options: {
      readonly after?: PrimaryKeyValue;
      readonly maxRecords?: number;
      readonly maxBytes?: number;
      readonly maxWorkingBytes?: number;
      readonly minimumSamples?: number;
      readonly minimumImprovement?: number;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<{
    readonly converted: number;
    readonly bytes: number;
    readonly continuation: PrimaryKeyValue | null;
  }> {
    this.keys.physical.records.assertConversionSupported();

    const maxRecords = options.maxRecords ?? 100;

    const maxBytes =
      options.maxBytes ??
      Math.min(8 * 1024 * 1024, this.resourceLimits.maxTransactionWorkingBytes / 4);

    if (
      !Number.isSafeInteger(maxRecords) ||
      maxRecords < 1 ||
      maxRecords > 10000 ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1
    )
      throw new RangeError("Invalid record conversion budget");

    options.signal?.throwIfAborted();

    return this.transaction(async (tx) => {
      const rows: QueryRow[] = [];
      const budget = this.createMaterializationBudget<QueryRow>();

      let bytes = 0,
        bounded = false;

      try {
        const schema = tx.getCollectionDefinitions().find((entry) => entry.name === collection);
        const encrypted = schema && encryptedFields(schema).length > 0;
        for await (let row of tx.query(
          {
            collection,
            where:
              options.after === undefined
                ? undefined
                : { type: "comparison", field: "$id", operator: "gt", value: options.after },
            orderBy: [{ field: "$id", direction: "ASC" }],
          },
          { signal: options.signal },
        )) {
          if (encrypted) {
            const bytes = await tx.get(recordKey(collection, row.id));
            if (!bytes) throw new Error("Missing record during physical conversion");
            row = {
              ...row,
              document: this.keys.physical.records.decode(
                bytes,
                this.resourceLimits.maxDocumentBytes,
                { schema },
                tx.resources,
              ),
            };
          }
          const size = Buffer.byteLength(JSON.stringify(row.document));

          if (rows.length >= maxRecords || bytes + size > maxBytes) {
            if (!rows.length) throw new ResourceExhaustedError("conversionBytes", maxBytes);
            bounded = true;
            break;
          }

          budget.add(row);
          rows.push(row);

          bytes += size;
        }

        for (const row of rows) {
          options.signal?.throwIfAborted();
          await tx[PHYSICAL_REWRITE](collection, row.id, row.document);
        }

        return { converted: rows.length, bytes, continuation: bounded ? rows.at(-1)!.id : null };
      } finally {
        budget.close();
      }
    });
  }

  public async migratePhysicalStorage(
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
  }> {
    this.assertAccess();
    destination.assertAccess();
    if (options.authorize !== true)
      throw new Error("Explicit physical migration authorization is required");
    if (this === destination || this.keys.namespace === destination.keys.namespace)
      throw new Error("Physical migration requires an isolated destination namespace");
    if (!this.storage.verifyExclusiveOwnership || !destination.storage.verifyExclusiveOwnership)
      throw new Error("Physical migration requires verified exclusive storage ownership");
    const maximum = options.maxRecords ?? 100,
      byteLimit = options.maxBytes ?? 4 * 1024 * 1024;
    if (
      !Number.isSafeInteger(maximum) ||
      maximum < 1 ||
      maximum > 10000 ||
      !Number.isSafeInteger(byteLimit) ||
      byteLimit < 1
    )
      throw new RangeError("Invalid physical migration budget");
    options.signal?.throwIfAborted();
    await this.keys.physical.admit?.();
    await destination.keys.physical.admit?.();
    await this.storage.verifyExclusiveOwnership();
    await destination.storage.verifyExclusiveOwnership();
    const sourceCoordination = storageCoordination(this.storage),
      targetCoordination = storageCoordination(destination.storage);
    if (
      sourceCoordination.active ||
      targetCoordination.active ||
      sourceCoordination.maintenance ||
      targetCoordination.maintenance
    )
      throw new Error("Physical migration requires quiescent runtimes");
    sourceCoordination.maintenance = targetCoordination.maintenance = true;
    let sourceOwner: OperationOwner | undefined;
    try {
      const sourceSnapshot = await this.acquireSnapshot("snapshot", undefined, true);
      sourceOwner = this.owners.get(sourceSnapshot)!;
      const signal = options.signal
        ? AbortSignal.any([options.signal, sourceOwner.signal])
        : sourceOwner.signal;
      const sourcePrimary = new PrimaryIndex(sourceOwner.storage, this.keys);
      const sourceContext = this.queryContext(sourceSnapshot);
      try {
        const definitions = [...sourceSnapshot.manifest.catalog.values()];
        // Envelopes authenticate the source namespace. Copying them would make them unreadable.
        if (definitions.some((schema) => encryptedFields(schema).length))
          throw new Error("Physical migration of encrypted fields requires a key-aware migration");
        // Foreign-key parents must be available before bounded child imports.
        const ordered: CollectionDefinition[] = [],
          visiting = new Set<string>(),
          done = new Set<string>();
        let cyclic = false;
        const visit = (schema: CollectionDefinition) => {
          if (done.has(schema.name)) return;
          if (visiting.has(schema.name)) {
            cyclic = true;
            return;
          }
          visiting.add(schema.name);
          for (const key of schema.foreignKeys ?? []) {
            const parent = sourceSnapshot.manifest.catalog.get(key.references.collection);
            if (!parent) throw new Error("Missing migration foreign-key parent");
            visit(parent);
          }
          visiting.delete(schema.name);
          done.add(schema.name);
          ordered.push(schema);
        };
        for (const schema of definitions.sort((a, b) =>
          a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
        ))
          visit(schema);
        const schemaIdentity = createHash("sha256")
          .update(ordered.map((schema) => collectionSchemaSignature(schema)).join("\n"))
          .digest("hex");
        const progressKey = "physical-migration";
        const result = destination.executeTransaction(
          async (tx) => {
            const stored = await tx.getMetadata(progressKey);
            let progress: PhysicalMigrationProgress;
            if (stored) {
              progress = destination.keys.physical.metadata.decodeMigration(stored);
              if (
                progress.source !== this.keys.namespace ||
                progress.sourceGeneration !== sourceSnapshot.manifest.transactionId ||
                progress.schemas !== schemaIdentity ||
                progress.targetEngine !== destination.keys.physical.id ||
                typeof progress.phase !== "string" ||
                ![
                  "copy",
                  "raw",
                  "administration",
                  "verify-source",
                  "verify-target",
                  "ready",
                  "cutover",
                ].includes(progress.phase) ||
                typeof progress.position !== "number" ||
                !Number.isSafeInteger(progress.position) ||
                progress.position < 0 ||
                typeof progress.records !== "number" ||
                !Number.isSafeInteger(progress.records) ||
                progress.records < 0 ||
                (progress.cursor !== null && typeof progress.cursor !== "string")
              )
                throw new Error("Physical migration progress/source binding mismatch");
              // Every batch owns the destination generation; unrelated writes invalidate resumption.
              const current = await destination.storage.get(destination.keys.manifestKey, {
                maxBytes: destination.resourceLimits.maxStorageReadBytes,
                signal,
              });
              if (
                !current ||
                destination.keys.physical.metadata.decodeManifest(current.data).transactionId !==
                  progress.destinationGeneration
              )
                throw new Error("Destination changed outside physical migration");
            } else {
              if (tx.getCollectionDefinitions().length)
                throw new Error("Physical migration destination must be empty");
              const current = await destination.storage.get(destination.keys.manifestKey, {
                maxBytes: destination.resourceLimits.maxStorageReadBytes,
                signal,
              });
              if (
                current &&
                destination.keys.physical.metadata.decodeManifest(current.data).primaryRoot
              )
                throw new Error("Physical migration destination has existing objects");
              tx.defineCollections(ordered);
              progress = {
                source: this.keys.namespace,
                sourceGeneration: sourceSnapshot.manifest.transactionId,
                schemas: schemaIdentity,
                targetEngine: destination.keys.physical.id,
                phase: "copy",
                position: 0,
                cursor: null,
                records: 0,
                destinationGeneration: tx.id,
              };
            }
            if (progress.phase === "cutover")
              return {
                phase: "cutover",
                records: progress.records as number,
                sourceGeneration: progress.sourceGeneration as string,
                destinationGeneration: progress.destinationGeneration as string,
              };
            let processed = 0,
              bytes = 0;
            const accept = (size: number) => {
              if (processed >= maximum || bytes + size > byteLimit) {
                if (!processed && size > byteLimit)
                  throw new ResourceExhaustedError("migrationBytes", byteLimit);
                return false;
              }
              processed++;
              bytes += size;
              return true;
            };
            if (cyclic && progress.phase === "copy") {
              // Keep all FK constraints active: a cyclic catalog is imported as one
              // bounded atomic unit, never as a partially valid visible graph.
              for (const schema of ordered)
                for await (const row of sourceContext.scanCollection(schema.name)) {
                  signal.throwIfAborted();
                  if (
                    !accept(
                      estimateBytes(row.document, byteLimit, this.resourceLimits.maxDocumentDepth),
                    )
                  )
                    throw new ResourceExhaustedError("cyclicMigrationBatch", maximum);
                  await tx[PHYSICAL_IMPORT](schema.name, row.id, row.document);
                  progress.records = (progress.records as number) + 1;
                }
              progress.phase = "raw";
              progress.position = 0;
              progress.cursor = null;
            }
            while (
              processed < maximum &&
              ["copy", "verify-source", "verify-target"].includes(progress.phase as string)
            ) {
              const position = progress.position as number;
              if (position >= ordered.length) {
                progress.phase =
                  progress.phase === "copy"
                    ? "raw"
                    : progress.phase === "verify-source"
                      ? "verify-target"
                      : "ready";
                progress.position = 0;
                progress.cursor = null;
                break;
              }
              const schema = ordered[position]!;
              const context =
                progress.phase === "verify-target" ? tx.createQueryContext() : sourceContext;
              let completed = true;
              try {
                const stream =
                  progress.cursor === null
                    ? context.scanCollection(schema.name)
                    : context.scanPrimaryRange(schema.name, {
                        gt: decodePrimaryIdentity(progress.cursor as string),
                      });
                for await (const row of stream) {
                  signal.throwIfAborted();
                  if (
                    !accept(
                      estimateBytes(row.document, byteLimit, this.resourceLimits.maxDocumentDepth),
                    )
                  ) {
                    completed = false;
                    break;
                  }
                  if (progress.phase === "copy") {
                    await tx[PHYSICAL_IMPORT](schema.name, row.id, row.document);
                    progress.records = (progress.records as number) + 1;
                  } else {
                    const other =
                      progress.phase === "verify-source"
                        ? await tx.getDocument(schema.name, row.id)
                        : await sourceContext.getDocument(schema.name, row.id);
                    if (!other || !isDeepStrictEqual(row.document, other))
                      throw new Error("Physical migration document equivalence failure");
                  }
                  progress.cursor = primaryIdentity(row.id);
                }
              } finally {
                if (context !== sourceContext) context.close();
              }
              if (!completed) break;
              progress.position = position + 1;
              progress.cursor = null;
            }
            if (progress.phase === "raw" && processed < maximum) {
              let completed = true;
              const stream = sourcePrimary.scanReferences(sourceSnapshot.manifest.primaryRoot, {
                ...(progress.cursor
                  ? { gt: new TextEncoder().encode(progress.cursor as string) }
                  : {}),
                signal,
              });
              for await (const entry of stream) {
                signal.throwIfAborted();
                if (
                  parseRecordKey(entry.key) ||
                  [
                    "__duraxis/metadata/sequences",
                    "__duraxis/metadata/idempotency",
                    "__duraxis/metadata/physical-migration",
                  ].includes(entry.key)
                ) {
                  if (!accept(0)) {
                    completed = false;
                    break;
                  }
                  progress.cursor = entry.key;
                  continue;
                }
                const data = await sourcePrimary.readObject(entry.ref, { maxBytes: byteLimit });
                if (!accept(data.length)) {
                  completed = false;
                  break;
                }
                const prefix = "__duraxis/metadata/";
                if (entry.key.startsWith(prefix))
                  tx.putMetadata(entry.key.slice(prefix.length), data);
                else tx.put(entry.key, data);
                progress.cursor = entry.key;
              }
              if (completed) {
                progress.phase = "administration";
                progress.position = 0;
                progress.cursor = null;
              }
            }
            while (progress.phase === "administration" && processed < maximum) {
              const position = progress.position as number;
              const key = position === 0 ? "sequences" : "idempotency";
              const reference = await sourcePrimary.getReference(
                sourceSnapshot.manifest,
                "__duraxis/metadata/" + key,
              );
              const data = reference
                ? await sourcePrimary.readObject(reference, { maxBytes: byteLimit })
                : null;
              let prepared: Uint8Array | null = null;
              if (data) {
                if (position === 0)
                  prepared = destination.keys.physical.metadata.encodeSequences(
                    this.keys.physical.metadata.decodeSequences(data) as Record<string, number>,
                  );
                else {
                  const live = Object.fromEntries(
                    Object.entries(this.keys.physical.metadata.decodeIdempotency(data))
                      .filter(([, entry]) => entry.expires > Date.now())
                      .map(([key, entry]) => [key, { id: tx.id, expires: entry.expires }]),
                  );
                  prepared = destination.keys.physical.metadata.encodeIdempotency(live);
                }
              }
              if (!accept(Math.max(prepared?.length ?? 0, data?.length ?? 0))) break;
              if (prepared) {
                if (position === 0) tx[PHYSICAL_IMPORT_SEQUENCES](prepared);
                else tx.putMetadata("idempotency", prepared);
              }
              progress.position = position + 1;
              if (progress.position === 2) {
                progress.phase = "verify-source";
                progress.position = 0;
                progress.cursor = null;
              }
            }
            if (progress.phase === "ready" && options.cutover) {
              await this.verifyPhysicalIntegrity({ signal }, true);
              await destination.verifyPhysicalIntegrity({ signal }, true);
              progress.phase = "cutover";
            }
            if (options.cutover && progress.phase !== "cutover")
              throw new Error("Physical migration is not ready for cutover");
            await this.storage.verifyExclusiveOwnership!();
            await destination.storage.verifyExclusiveOwnership!();
            const source = await this.storage.get(this.keys.manifestKey, {
              signal,
              maxBytes: this.resourceLimits.maxStorageReadBytes,
            });
            if (
              (source
                ? this.keys.physical.metadata.decodeManifest(source.data).transactionId
                : "") !== progress.sourceGeneration
            )
              throw new Error("Source changed during physical migration");
            progress.destinationGeneration = tx.id;
            tx.putMetadata(
              progressKey,
              destination.keys.physical.metadata.encodeMigration(progress),
            );
            return {
              phase: progress.phase as string,
              records: progress.records as number,
              sourceGeneration: progress.sourceGeneration as string,
              destinationGeneration: tx.id,
            };
          },
          undefined,
          undefined,
          { signal },
          true,
        );
        sourceOwner.holdCleanup(result);
        return await result;
      } finally {
        sourceContext.close();
      }
    } finally {
      sourceOwner?.finish();
      if (sourceOwner && !sourceOwner.isDisposed) await sourceOwner.whenDisposed();
      sourceCoordination.maintenance = targetCoordination.maintenance = false;
    }
  }

  public async reorganizePhysicalRecords(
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
  }> {
    const records = this.keys.physical.records,
      maximum = options.maxRecords ?? 100,
      byteLimit = options.maxBytes ?? 4 * 1024 * 1024;
    if (
      options.authorize !== true ||
      !records.prepareDocument ||
      !records.estimateRead ||
      !records.policyForLayout
    )
      throw new Error("Explicit APSE record reorganization authorization is required");
    if (
      !Number.isSafeInteger(maximum) ||
      maximum < 1 ||
      maximum > 10000 ||
      !Number.isSafeInteger(byteLimit) ||
      byteLimit < 1 ||
      !Number.isSafeInteger(options.expectedReads) ||
      options.expectedReads < 1 ||
      (options.policy !== undefined &&
        !["compact", "grouped", "selective"].includes(options.policy)) ||
      (options.maxWorkingBytes !== undefined &&
        (!Number.isSafeInteger(options.maxWorkingBytes) || options.maxWorkingBytes < 1)) ||
      (options.minimumSamples !== undefined &&
        (!Number.isSafeInteger(options.minimumSamples) || options.minimumSamples < 1)) ||
      (options.minimumImprovement !== undefined &&
        (!Number.isFinite(options.minimumImprovement) ||
          options.minimumImprovement < 0 ||
          options.minimumImprovement >= 1))
    )
      throw new RangeError("Invalid record reorganization budget or policy");
    if (!Number.isFinite(options.horizonMonths ?? 1) || (options.horizonMonths ?? 1) < 0)
      throw new RangeError("Invalid physical retention horizon");
    return this.transaction(
      async (tx) => {
        tx[PHYSICAL_MAINTENANCE]();
        const context = tx.createQueryContext(),
          rows: QueryRow[] = [],
          budget = this.createMaterializationBudget<QueryRow>({
            ...this.resourceLimits,
            maxQueryWorkingBytes: Math.min(
              this.resourceLimits.maxQueryWorkingBytes,
              options.maxWorkingBytes ?? this.resourceLimits.maxQueryWorkingBytes,
            ),
          });
        try {
          const schema = context.snapshot.manifest.catalog.get(collection);
          if (!schema) throw new Error("Unknown collection");
          const fields = options.projectedFields;
          if (fields?.some((field) => !Object.hasOwn(schema.fields ?? {}, field)))
            throw new Error("Record policy forecast requires declared fields");
          const activePolicy = await records.policyForLayout!(
            context.snapshot.manifest.physicalLayouts!.get(collection)!,
            {
              storage: tx[TRANSACTION_COMMIT_STORAGE](),
              resources: tx.resources,
              signal: options.signal,
            },
          );
          const observed =
            fields === undefined && options.policy === undefined
              ? records.workload?.(collection)
              : undefined;
          if (
            fields === undefined &&
            options.policy === undefined &&
            (!observed ||
              observed.samples < (options.minimumSamples ?? 32) ||
              observed.confidence < 0.7)
          )
            return {
              converted: 0,
              policy: activePolicy,
              currentPolicy: activePolicy,
              continuation: null,
              reason:
                "Conservative layout: insufficient physical workload evidence; supply an explicit policy or field forecast",
              confidence: observed?.confidence ?? 0,
              expectedBenefit: 0,
              observedWrites: observed?.writes ?? 0,
              observedWriteBytes: observed?.writeBytes ?? 0,
              observedCodecMs: observed?.codecMs ?? 0,
              candidates: [],
            };
          const groups = observed?.groups ?? [{ fields, weight: 1 }];
          const anticipatedWrites =
            observed && observed.writes > 0 ? observed.writes / Math.max(1, observed.samples) : 0;
          const observedCodecMsPerWrite =
            observed && observed.writes > 0 ? observed.codecMs / observed.writes : undefined;
          const primary = new PrimaryIndex(tx[TRANSACTION_COMMIT_STORAGE](), this.keys);
          let bytes = 0,
            bounded = false,
            currentScore = 0,
            maintenance = 0;
          const candidates = (
            options.policy ? [options.policy] : (["compact", "grouped", "selective"] as const)
          ).map((policy) => ({ policy, score: 0, maintenance: 0, codecMs: 0 }));
          const optimizer = this.queryPlanning.options;
          if (
            optimizer.objective === "monetary-cost" &&
            optimizer.storageProfile.writeRequestPriceUsd === undefined
          )
            throw new Error(
              "Record reorganization requires configured write pricing; no abstract cost is treated as currency",
            );
          const cost = (value: { requests: number; bytes: number; decodedBytes: number }) =>
            materializationCost(
              "projected-record",
              value.requests,
              value.bytes,
              optimizer.storageProfile,
              optimizer.objective,
            ).totalCost +
            (optimizer.objective === "monetary-cost"
              ? 0
              : (value.decodedBytes / 64) * optimizer.storageProfile.cpuUnitCost);
          const writeCost = (size: number) =>
            optimizer.objective === "monetary-cost"
              ? (optimizer.storageProfile.writeRequestPriceUsd! +
                  (size / 1e9) * optimizer.storageProfile.transferPricePerGbUsd!) /
                optimizer.storageProfile.monetaryUnitUsd!
              : cost({ requests: 1, bytes: size, decodedBytes: size });
          const codecCost = (size: number, measuredMs?: number) =>
            (measuredMs !== undefined && measuredMs > 0 ? measuredMs : size / 64) *
            optimizer.storageProfile.cpuUnitCost;
          const retention = (size: number) =>
            optimizer.objective === "monetary-cost"
              ? ((size / 1e9) *
                  (optimizer.storageProfile.storagePricePerGbMonthUsd ?? 0) *
                  (options.horizonMonths ?? 1)) /
                optimizer.storageProfile.monetaryUnitUsd! /
                options.expectedReads
              : 0;
          const encrypted = encryptedFields(schema).length > 0;
          for await (let row of tx.query(
            {
              collection,
              where:
                options.after === undefined
                  ? undefined
                  : { type: "comparison", field: "$id", operator: "gt", value: options.after },
              orderBy: [{ field: "$id", direction: "ASC" }],
            },
            { signal: options.signal },
          )) {
            const reference = await primary.getReference(
              context.snapshot.manifest,
              recordKey(collection, row.id),
            );
            if (!reference) throw new Error("Missing record during physical reorganization");
            const original = await primary.readObject(reference, {
              document: true,
              maxBytes: this.resourceLimits.maxStorageReadBytes,
            });
            if (rows.length >= maximum || bytes + original.length > byteLimit) {
              if (!rows.length) throw new ResourceExhaustedError("reorganizationBytes", byteLimit);
              bounded = true;
              break;
            }
            if (encrypted)
              row = {
                ...row,
                document: records.decode(
                  original,
                  this.resourceLimits.maxDocumentBytes,
                  { schema },
                  tx.resources,
                ),
              };
            budget.add(row);
            rows.push(row);
            bytes += original.length;
            currentScore += groups.reduce(
              (sum, group) =>
                sum + group.weight * cost(records.estimateRead!(original, group.fields)),
              0,
            );
            currentScore += retention(original.length);
            currentScore += anticipatedWrites * writeCost(original.length);
            currentScore += anticipatedWrites * codecCost(original.length, observedCodecMsPerWrite);
            maintenance += cost({
              requests: 1,
              bytes: original.length,
              decodedBytes: records.logicalBytes(original),
            });
            for (const candidate of candidates) {
              const codecStarted = performance.now();
              const prepared = await records.prepareDocument!(
                row.document,
                schema,
                context.snapshot.manifest.physicalLayouts?.get(collection),
                this.resourceLimits,
                tx.resources,
                options.signal,
                candidate.policy,
              );
              const codecMs = performance.now() - codecStarted;
              if (prepared.length > byteLimit)
                throw new ResourceExhaustedError("reorganizationBytes", byteLimit);
              candidate.score += groups.reduce(
                (sum, group) =>
                  sum + group.weight * cost(records.estimateRead!(prepared, group.fields)),
                0,
              );
              candidate.score += retention(prepared.length);
              candidate.score += anticipatedWrites * writeCost(prepared.length);
              candidate.score += anticipatedWrites * codecCost(prepared.length, codecMs);
              candidate.maintenance +=
                writeCost(prepared.length) + codecCost(prepared.length, codecMs);
              candidate.codecMs += codecMs;
            }
          }
          candidates.sort((a, b) => a.score - b.score || a.policy.localeCompare(b.policy));
          const selected = candidates[0]!,
            improvement = currentScore - selected.score;
          const candidateEstimates = candidates.map((candidate) => ({
            policy: candidate.policy,
            estimatedReadCost: candidate.score,
            estimatedRewriteCost: candidate.maintenance,
            estimatedCodecMs: candidate.codecMs,
          }));
          const decision = {
            currentPolicy: activePolicy,
            confidence: observed?.confidence ?? 1,
            expectedBenefit: Math.max(0, improvement / Math.max(1, currentScore)),
            observedWrites: observed?.writes ?? 0,
            observedWriteBytes: observed?.writeBytes ?? 0,
            observedCodecMs: observed?.codecMs ?? 0,
            candidates: candidateEstimates,
          };
          if (
            activePolicy !== selected.policy &&
            Date.now() -
              (context.snapshot.manifest.physicalMaintenance?.get(`record-layout:${collection}`) ??
                0) <
              60000
          )
            return {
              converted: 0,
              policy: selected.policy,
              ...decision,
              continuation: null,
              reason: "Retained current layout: physical maintenance cooldown",
            };
          // Forecasts are explicit administrative inputs; all candidate sizes/ranges are measured from this snapshot.
          if (
            !rows.length ||
            options.expectedReads < 32 ||
            improvement <= currentScore * (options.minimumImprovement ?? 0.15) ||
            improvement * options.expectedReads <= maintenance + selected.maintenance
          )
            return {
              converted: 0,
              policy: selected.policy,
              ...decision,
              continuation: null,
              reason:
                "Retained current records: insufficient forecast, hysteresis or unamortized maintenance",
            };
          tx[PHYSICAL_RECORD_POLICY](collection, selected.policy);
          for (const row of rows) {
            options.signal?.throwIfAborted();
            await tx[PHYSICAL_REWRITE](collection, row.id, row.document);
          }
          return {
            converted: rows.length,
            policy: selected.policy,
            ...decision,
            continuation: bounded ? rows.at(-1)!.id : null,
            reason:
              "Measured authenticated ranges amortize bounded conversion over the explicit read forecast",
          };
        } finally {
          budget.close();
          context.close();
        }
      },
      { signal: options.signal },
    );
  }

  public async reorganizePhysicalIndex(options: {
    readonly authorize: true;
    readonly index: string;
    readonly targetPageBytes?: number;
    readonly maxEntries?: number;
    readonly maxBytes?: number;
    readonly maxWorkingBytes?: number;
    readonly horizonOperations?: number;
    readonly horizonMonths?: number;
    readonly signal?: AbortSignal;
  }): Promise<{ changed: boolean; reason: string; entries: number }> {
    if (options.authorize !== true || !this.keys.physical.indexes.withPolicy)
      throw new Error("Explicit APSE physical reorganization authorization is required");
    const maxEntries = options.maxEntries ?? 100000,
      maxBytes = options.maxBytes ?? 16 * 1024 * 1024,
      maxWorkingBytes = options.maxWorkingBytes ?? this.resourceLimits.maxTransactionWorkingBytes,
      horizon = options.horizonOperations ?? 100000;
    if (!Number.isFinite(options.horizonMonths ?? 1) || (options.horizonMonths ?? 1) < 0)
      throw new RangeError("Invalid physical retention horizon");
    if (
      ![
        maxEntries,
        maxBytes,
        maxWorkingBytes,
        horizon,
        ...(options.targetPageBytes === undefined ? [] : [options.targetPageBytes]),
      ].every((value) => Number.isSafeInteger(value) && value > 0)
    )
      throw new RangeError("Invalid physical reorganization budget");
    return this.transaction(
      async (tx) => {
        tx[PHYSICAL_MAINTENANCE]();
        const context = tx.createQueryContext();
        try {
          const snapshot = context.snapshot,
            root =
              options.index === "primary"
                ? snapshot.manifest.primaryRoot
                : snapshot.manifest.indexRoots.get(options.index);
          if (root === undefined) throw new Error("Unknown physical index");
          if (root === null)
            return {
              changed: false,
              reason: "Empty index selects its policy at creation",
              entries: 0,
            };
          const indexes =
            this.keys.physical.indexes.forIndex?.(options.index) ?? this.keys.physical.indexes;
          const pinned = indexes.forRoot?.(root) ?? indexes;
          const current = pinned.resolvePagePolicy(),
            maxNodes = maxEntries * 2 + 129;
          if (maxWorkingBytes < pinned.pages.maxBytes * 3)
            return {
              changed: false,
              reason: "Deferred: working-memory limit is below one bounded page inspection",
              entries: 0,
            };

          const inspection = tx.resources.child({ workingBytes: maxWorkingBytes });
          let entryCount = 0,
            bytes = 0,
            sampleCount = 0,
            sampleBytes = 0;
          try {
            const scanNodes = new BPlusTreeNodeCache(
              new BPlusTreeNodeStore(tx[TRANSACTION_COMMIT_STORAGE](), this.keys),
              256,
              maxWorkingBytes,
              inspection,
              pinned,
            );
            try {
              const tree = new BPlusTree(scanNodes, undefined, pinned);
              for await (const entry of tree.scan(root, {
                signal: options.signal,
                limit: maxEntries + 1,
                maxNodes,
              })) {
                entryCount++;
                bytes += entry.key.byteLength + entry.value.byteLength;
                if (sampleCount < 64) {
                  sampleCount++;
                  sampleBytes += entry.key.byteLength + entry.value.byteLength;
                }
                if (entryCount > maxEntries)
                  return {
                    changed: false,
                    reason: "Deferred: index exceeds the configured bounded maintenance batch",
                    entries: entryCount,
                  };
                if (bytes > maxBytes)
                  return {
                    changed: false,
                    reason: "Deferred: index exceeds the configured input-byte budget",
                    entries: entryCount,
                  };
              }
            } catch (error) {
              if (error instanceof ResourceExhaustedError && error.resource === "scanNodes")
                return {
                  changed: false,
                  reason: "Deferred: index inspection reached its bounded page budget",
                  entries: entryCount,
                };
              throw error;
            } finally {
              scanNodes.dispose();
            }

            let validation;
            try {
              validation = await new BPlusTreeValidator(
                new BPlusTreeNodeStore(tx[TRANSACTION_COMMIT_STORAGE](), this.keys),
                undefined,
                undefined,
                pinned,
              ).validate(
                root,
                {
                  signal: options.signal,
                  maxReferences: maxNodes,
                  maxReads: maxNodes,
                  maxReadBytes: Math.min(Number.MAX_SAFE_INTEGER, maxWorkingBytes * 16),
                  maxWorkingBytes,
                },
                inspection,
              );
            } catch (error) {
              if (error instanceof ResourceExhaustedError)
                return {
                  changed: false,
                  reason: "Deferred: index validation reached its configured resource budget",
                  entries: entryCount,
                };
              throw error;
            }
            if (!validation.valid)
              throw new Error(
                "Physical index must pass integrity validation before reorganization",
              );
            if (validation.entryCount !== entryCount)
              throw new Error("Physical index changed while preparing reorganization");
            const entryBytes = sampleCount ? sampleBytes / sampleCount : 128;
            const candidatePolicies =
              options.targetPageBytes === undefined
                ? (indexes.candidatePolicies?.() ?? [])
                : [
                    {
                      ...current,
                      leafBytes: options.targetPageBytes,
                      internalBytes: options.targetPageBytes,
                    },
                  ];
            const decision = indexes.planReorganization?.(root, candidatePolicies, {
              entries: entryCount,
              entryBytes,
              maintenanceBytes: Math.ceil(entryCount * entryBytes * 2),
              elapsedMs:
                Date.now() - (snapshot.manifest.physicalMaintenance?.get(options.index) ?? 0),
              maxBytes,
              horizon,
              horizonMonths: options.horizonMonths ?? 1,
            });
            if (!decision?.approved)
              return {
                changed: false,
                reason: decision?.reason ?? "No qualified physical policy decision",
                entries: entryCount,
              };
            tx[PHYSICAL_REORGANIZATION]({
              index: options.index,
              policy: decision.policy,
              maxEntries,
              maxBytes,
              maxWorkingBytes,
              at: Date.now(),
            });
            return { changed: true, reason: decision.reason, entries: entryCount };
          } finally {
            inspection.close();
          }
        } finally {
          context.close();
        }
      },
      { signal: options.signal },
    );
  }

  public analyze(collection: string, options: AnalyzeOptions = {}): Promise<CollectionStatistics> {
    const admission = this.resources.reserve({ queuedOperations: 1 });
    const previous = this.analysisTasks.get(collection);

    const run = () => this.analyzeSnapshot(collection, options);

    const task = previous ? previous.then(run, run) : run();

    this.analysisTasks.set(collection, task);

    const cleanup = () => {
      admission.release();
      if (this.analysisTasks.get(collection) === task) this.analysisTasks.delete(collection);
    };

    task.then(cleanup, cleanup);

    return task;
  }

  private async analyzeSnapshot(
    collection: string,
    options: AnalyzeOptions = {},
  ): Promise<CollectionStatistics> {
    options.signal?.throwIfAborted();

    const analysisRevision = this.queryPlanning.analysisRevision;
    const snapshot = await this.acquireSnapshot();
    const context = this.queryContext(snapshot);

    const unbind = this.bindSignal(context, options.signal);

    try {
      const statistics = await collectStatistics(context, collection, options);

      if (analysisRevision !== this.queryPlanning.analysisRevision) return statistics;

      context.close();

      this.finishSnapshot(snapshot);

      options.signal?.throwIfAborted();

      const current = await this.acquireSnapshot();

      try {
        options.signal?.throwIfAborted();

        if (
          analysisRevision !== this.queryPlanning.analysisRevision ||
          current.manifest.transactionId !== statistics.generation
        )
          return statistics;

        this.queryPlanning.setStatistics(statistics);
      } finally {
        this.finishSnapshot(current);
      }

      options.signal?.throwIfAborted();

      if (options.persist ?? this.queryPlanning.options.statistics.persist) {
        this.pendingStatisticsPersistence = true;
        if (!this.active.size && !this.pendingSnapshotAcquisitions) await this.persistStatistics();
      }

      return statistics;
    } finally {
      unbind();
      context.close();
      this.finishSnapshot(snapshot);
    }
  }

  public getOptimizerMaintenanceStatus() {
    return Object.freeze({
      queuedCollections: this.statisticsQueue.size,
      analyzingCollections: this.analysisTasks.size,
      persistencePending: this.pendingStatisticsPersistence,
      lastFailure: this.statisticsFailure ?? null,
      physical: this.getPhysicalMaintenanceStatus(),
    });
  }

  public getPhysicalMaintenanceStatus() {
    return Object.freeze({
      ...this.physicalMaintenanceState,
      mode: this.automaticPhysicalMaintenance?.mode ?? "manual",
      queuedTasks: this.physicalMaintenanceQueue.size,
    });
  }

  public pausePhysicalMaintenance(): void {
    if (!this.automaticPhysicalMaintenance || this.closed) return;
    this.physicalMaintenancePaused = true;
    this.physicalMaintenanceState.state = "paused";
    this.physicalMaintenanceActive?.abort(
      new OperationCancelledError("Physical maintenance paused"),
    );
  }

  public resumePhysicalMaintenance(): void {
    if (!this.automaticPhysicalMaintenance || this.closed) return;
    this.physicalMaintenancePaused = false;
    this.physicalMaintenanceState.state = this.physicalMaintenanceQueue.size ? "queued" : "idle";
    this.pumpStatistics();
  }

  public cancelPhysicalMaintenance(): void {
    this.physicalMaintenanceQueue.clear();
    this.physicalMaintenanceActive?.abort(
      new OperationCancelledError("Physical maintenance cancelled"),
    );
    if (!this.closed) this.physicalMaintenanceState.state = "idle";
  }

  private requestPhysicalMaintenance(collection: string): void {
    const config = this.automaticPhysicalMaintenance;
    if (!config || this.closed || this.physicalMaintenancePaused) return;
    const ready = this.keys.physical.maintenanceReadiness?.(collection, config.minimumSamples);
    if (ready?.records) this.physicalMaintenanceQueue.add(`record:${collection}`);
    if (ready?.indexes && this.keys.physical.indexes.planReorganization)
      this.physicalMaintenanceQueue.add("indexes");

    if (this.physicalMaintenanceQueue.size > 256)
      this.physicalMaintenanceQueue.delete(this.physicalMaintenanceQueue.values().next().value!);
    if (this.physicalMaintenanceQueue.size) {
      this.physicalMaintenanceState.state = "queued";
      if (
        this.queryPlanning.options.statistics.persist ||
        Date.now() - this.physicalMaintenanceLastBatchAt >= config.minIntervalMs
      )
        this.pendingStatisticsPersistence = true;
      this.pumpStatistics();
    }
  }

  private async ensureStatisticsLoaded(snapshot: Snapshot): Promise<void> {
    if (
      this.statisticsLoaded ||
      (this.queryPlanning.options.strategy === "rule-based" &&
        !this.keys.physical.captureSnapshot) ||
      (!this.queryPlanning.options.statistics.persist && !this.automaticPhysicalMaintenance)
    )
      return;

    if (this.statisticsLoading) return this.statisticsLoading;

    const owner = this.owners.get(snapshot)!;

    this.statisticsLoading = (async () => {
      try {
        const value = await owner.storage.get(this.keys.statisticsKey, {
          maxBytes: Math.min(
            this.queryPlanning.options.maxStatisticsBytes,
            this.resourceLimits.maxStorageReadBytes,
          ),
        });

        if (
          value &&
          this.queryPlanning.restore(
            value.data,
            snapshot.manifest.catalog,
            snapshot.manifest.transactionId,
          ) === 0
        )
          this.statisticsFailure = "PersistedStatistics:empty or incompatible cache";
      } catch (error) {
        if (!(
          error instanceof ResourceExhaustedError ||
          (error instanceof StorageError && ["CORRUPTION", "RESOURCE_LIMIT"].includes(error.code))
        ))
          throw error;

        this.statisticsFailure = `PersistedStatistics:${error instanceof StorageError ? error.code : "RESOURCE_LIMIT"}`;
        this.metrics.statisticsRefreshFailures++;
      }

      this.statisticsLoaded = true;
    })();

    try {
      await this.statisticsLoading;
    } finally {
      this.statisticsLoading = undefined;
    }
  }

  private async persistStatistics(): Promise<void> {
    if (
      !this.pendingStatisticsPersistence ||
      Date.now() < this.statisticsPersistenceRetryAt ||
      this.closed ||
      this.active.size ||
      this.pendingSnapshotAcquisitions
    )
      return;

    const snapshot = await this.acquireSnapshot();

    this.pendingStatisticsPersistence = false;

    const owner = this.owners.get(snapshot)!;

    let encoding: ResourceReservation | undefined;

    try {
      encoding = owner.scope.reserve({
        workingBytes: this.queryPlanning.options.maxStatisticsBytes * 4,
      });

      const bytes = this.queryPlanning.serialize();

      if (bytes.byteLength > this.queryPlanning.options.maxStatisticsBytes)
        throw new ResourceExhaustedError(
          "statisticsBytes",
          this.queryPlanning.options.maxStatisticsBytes,
        );

      const previous = await owner.storage.get(this.keys.statisticsKey, {
        maxBytes: Math.min(
          this.queryPlanning.options.maxStatisticsBytes,
          this.resourceLimits.maxStorageReadBytes,
        ),
      });

      const result = await owner.storage.put(this.keys.statisticsKey, bytes, {
        condition: previous
          ? { type: "if-version", version: previous.version }
          : { type: "if-absent" },
      });

      if (!result.success) {
        this.pendingStatisticsPersistence = true;

        this.statisticsPersistenceRetryAt =
          Date.now() + this.queryPlanning.options.statistics.minRefreshIntervalMs;
      } else this.statisticsPersistenceRetryAt = 0;
    } catch (error) {
      this.pendingStatisticsPersistence = true;

      this.statisticsPersistenceRetryAt =
        Date.now() + this.queryPlanning.options.statistics.minRefreshIntervalMs;

      throw error;
    } finally {
      encoding?.release();
      owner.finish();
    }
  }

  private requestStatistics(collection: string): void {
    this.requestPhysicalMaintenance(collection);
    if (
      this.closed ||
      this.queryPlanning.options.strategy === "rule-based" ||
      !this.queryPlanning.options.statistics.autoAnalyze ||
      !this.queryPlanning.needsRefresh(collection)
    )
      return;

    const attempted = this.statisticsAttempts.get(collection);

    if (
      attempted !== undefined &&
      Date.now() - attempted < this.queryPlanning.options.statistics.minRefreshIntervalMs
    )
      return;

    if (this.statisticsQueue.size < 64) this.statisticsQueue.add(collection);

    this.pumpStatistics();
  }

  private pumpStatistics(): void {
    const physicalTask =
      this.automaticPhysicalMaintenance && !this.physicalMaintenancePaused
        ? this.physicalMaintenanceQueue.values().next().value
        : undefined;
    const collection = this.statisticsQueue.values().next().value;
    if (
      this.closed ||
      this.maintenanceTask ||
      this.active.size ||
      this.operations.size ||
      this.pendingSnapshotAcquisitions ||
      (physicalTask === undefined && collection === undefined && !this.pendingStatisticsPersistence)
    )
      return;

    if (physicalTask !== undefined) {
      const config = this.automaticPhysicalMaintenance!;
      const wait = config.minIntervalMs - (Date.now() - this.physicalMaintenanceLastBatchAt);
      if (this.physicalMaintenanceLastBatchAt && wait > 0) {
        if (!this.physicalMaintenanceTimer) {
          this.physicalMaintenanceTimer = setTimeout(() => {
            this.physicalMaintenanceTimer = undefined;
            this.pumpStatistics();
          }, wait);
          this.physicalMaintenanceTimer.unref?.();
        }
        return;
      }
      this.physicalMaintenanceQueue.delete(physicalTask);
    }

    if (physicalTask === undefined && collection !== undefined)
      this.statisticsQueue.delete(collection);

    const physicalController = physicalTask === undefined ? undefined : new AbortController();
    if (physicalTask !== undefined && physicalController) {
      this.physicalMaintenanceActive = physicalController;
      this.physicalMaintenanceState.state = "running";
      this.physicalMaintenanceState.activeTask = physicalTask;
    }

    this.maintenanceTask = (async (): Promise<void> => {
      const started = performance.now();
      try {
        await this.yieldMaintenanceTurn();

        if (this.closed) return;

        if (this.active.size || this.operations.size || this.pendingSnapshotAcquisitions) {
          if (physicalTask !== undefined) this.physicalMaintenanceQueue.add(physicalTask);
          if (collection !== undefined) this.statisticsQueue.add(collection);
          return;
        }

        try {
          if (physicalTask !== undefined) {
            physicalController!.signal.throwIfAborted();
            if (this.physicalMaintenancePaused) return;
            await this.runPhysicalMaintenanceTask(physicalTask, physicalController!.signal);
            if (physicalTask !== "indexes") {
              this.physicalMaintenanceLastBatchAt = Date.now();
              this.physicalMaintenanceState.lastBatchAt = this.physicalMaintenanceLastBatchAt;
              this.physicalMaintenanceState.completedBatches++;
            }
            this.physicalMaintenanceState.lastFailure = null;
          } else if (collection !== undefined) {
            const snapshot = await this.acquireSnapshot();

            const exists = snapshot.manifest.catalog.has(collection);

            this.finishSnapshot(snapshot);

            if (!exists) return;

            if (this.statisticsAttempts.size >= 128)
              this.statisticsAttempts.delete(this.statisticsAttempts.keys().next().value!);

            this.statisticsAttempts.set(collection, Date.now());

            const options = this.queryPlanning.options.statistics;

            await this.analyze(collection, {
              mode: "sample",
              maxRecords: options.sampleRecords,
              maxBytes: options.maxBytes,
              maxStorageRequests: options.maxRequests,
              maxDurationMs: options.maxDurationMs,
              maxWorkingBytes: options.maxWorkingBytes,
              signal: this.maintenanceCancellation.signal,
            });

            this.metrics.statisticsRefreshes++;
          } else await this.persistStatistics();
        } catch (error) {
          if (physicalTask === undefined) {
            this.metrics.statisticsRefreshFailures++;
            this.statisticsFailure =
              error instanceof Error ? error.name : "Unknown statistics maintenance failure";
          } else
            this.physicalMaintenanceState.lastFailure =
              error instanceof StorageError
                ? `StorageError:${error.code}`
                : error instanceof Error
                  ? error.name
                  : "Unknown failure";

          const interrupted =
            error instanceof ResourceExhaustedError ||
            error instanceof OperationCancelledError ||
            this.maintenanceCancellation.signal.aborted ||
            (error instanceof StorageError && error.code === "RESOURCE_LIMIT");

          if (physicalTask !== undefined && this.physicalMaintenancePaused)
            this.physicalMaintenanceQueue.add(physicalTask);
          if (!interrupted)
            this.cleanupFailures.push(new Error("Statistics maintenance failed", { cause: error }));
        } finally {
          this.metrics.statisticsMaintenanceMs += performance.now() - started;
        }
      } finally {
        if (this.physicalMaintenanceActive === physicalController)
          this.physicalMaintenanceActive = undefined;
        this.physicalMaintenanceState.activeTask = null;
        this.maintenanceTask = undefined;
        if (this.physicalMaintenancePaused && this.automaticPhysicalMaintenance)
          this.physicalMaintenanceState.state = "paused";
        else if (
          this.physicalMaintenanceQueue.size ||
          this.statisticsQueue.size ||
          this.pendingStatisticsPersistence
        ) {
          this.physicalMaintenanceState.state = this.physicalMaintenanceQueue.size
            ? "queued"
            : "idle";
          this.pumpStatistics();
        } else
          this.physicalMaintenanceState.state = this.automaticPhysicalMaintenance
            ? "idle"
            : "disabled";
      }
    })();
  }

  private yieldMaintenanceTurn(): Promise<void> {
    return new Promise<void>((resolve) => setImmediate(resolve));
  }

  private async runPhysicalMaintenanceTask(task: string, signal: AbortSignal): Promise<void> {
    const config = this.automaticPhysicalMaintenance;
    if (!config) return;
    const combined = AbortSignal.any([signal, this.maintenanceCancellation.signal]);
    combined.throwIfAborted();

    if (task === "indexes") {
      const snapshot = await this.acquireSnapshot("snapshot", undefined, true);
      try {
        if (snapshot.manifest.primaryRoot) this.physicalMaintenanceQueue.add("index:primary");
        for (const name of snapshot.manifest.indexRoots.keys())
          this.physicalMaintenanceQueue.add(`index:${name}`);
      } finally {
        this.finishSnapshot(snapshot);
      }
      return;
    }

    if (task.startsWith("record:")) {
      const collection = task.slice("record:".length);
      if (config.expectedRecordReadsPerRecord < 32) {
        this.physicalMaintenanceState.lastDecision = {
          task,
          state: "deferred",
          reason: "No per-record read forecast is configured",
          expectedRecordReadsPerRecord: 0,
        };
        return;
      }
      const result = await this.reorganizePhysicalRecords(collection, {
        authorize: true,
        expectedReads: config.expectedRecordReadsPerRecord,
        horizonMonths: config.horizonMonths,
        maxRecords: config.maxBatchRecords,
        maxBytes: config.maxBatchBytes,
        maxWorkingBytes: config.maxWorkingBytes,
        minimumSamples: config.minimumSamples,
        signal: combined,
      });
      this.physicalMaintenanceState.lastDecision = {
        task,
        state: result.converted ? "committed" : "deferred",
        ...result,
      };
      if (result.continuation !== null && result.converted > 0 && !this.physicalMaintenancePaused)
        this.physicalMaintenanceQueue.add(task);
      return;
    }

    if (task.startsWith("index:")) {
      const index = task.slice("index:".length);
      const result = await this.reorganizePhysicalIndex({
        authorize: true,
        index,
        maxEntries: config.maxBatchEntries,
        maxBytes: config.maxBatchBytes,
        maxWorkingBytes: config.maxWorkingBytes,
        horizonOperations: config.horizonOperations,
        horizonMonths: config.horizonMonths,
        signal: combined,
      });
      this.physicalMaintenanceState.lastDecision = {
        task,
        state: result.changed ? "committed" : "deferred",
        reason: result.reason,
        entries: result.entries,
        ...(this.keys.physical.diagnostics?.().decisions
          ? { estimate: this.keys.physical.diagnostics().decisions }
          : {}),
      };
      return;
    }
  }

  public executePlan(
    query: AggregateQuery,
    plan: PhysicalPlan,
    options?: QueryExecutorOptions,
  ): AsyncIterable<RelationalRow>;
  public executePlan(
    query: LogicalQuery,
    plan: PhysicalPlan,
    options?: QueryExecutorOptions,
  ): AsyncIterable<QueryRow>;
  public executePlan(
    query: LogicalQuery,
    plan: PhysicalPlan,
    options?: QueryExecutorOptions,
  ): AsyncIterable<QueryRow | RelationalRow> {
    if (!!plan.relational !== !!query.relational)
      throw new Error("Physical relational plan is incompatible with the logical query");

    if (query.relational) {
      query = structuredClone(query);
      plan = structuredClone(plan);
    }

    if (plan.collection != query.collection) throw new Error("Plan and query collections differ");

    if (
      plan.limit != query.limit ||
      JSON.stringify(plan.projection ?? null) != JSON.stringify(query.projection ?? null) ||
      JSON.stringify(plan.requiredOrdering) != JSON.stringify(query.orderBy ?? [])
    )
      throw new Error("Physical plan is incompatible with the logical query");

    const database = this;

    const iterator = (async function* () {
      const snapshot = await database.acquireSnapshot("query");
      const context = database.queryContext(snapshot);

      context.bindCancellation(() => iterator.return(undefined));

      const unbindSignal = database.bindSignal(context, options?.signal);

      try {
        const source = database.planCompiler.compile(
          {
            ...plan,
            residualPredicate: query.where,
            accessPolicy:
              query.accessPolicy === "require-index" ? "require-index" : plan.accessPolicy,
          },
          context.catalog,
        );

        const expected = database.planner.plan(query, context.catalog, context.limits);

        if (!query.relational) database.queryPlanning.prepareMaterialization(query, context);

        if (query.relational) {
          const { optimizer: suppliedDiagnostics, ...supplied } = plan;

          const { optimizer: chosenDiagnostics, ...selected } = database.queryPlanning.plan(
            query,
            context,
          );

          if (
            JSON.stringify(supplied) !== JSON.stringify(expected) &&
            JSON.stringify(supplied) !== JSON.stringify(selected)
          )
            throw new Error("Physical aggregate plan is incompatible with the logical query");
        }

        if (
          JSON.stringify(plan.joins ?? []) !== JSON.stringify(expected.joins ?? []) ||
          plan.alias !== expected.alias ||
          plan.resultMode !== expected.resultMode ||
          JSON.stringify(plan.drivingPredicate) !== JSON.stringify(expected.drivingPredicate)
        )
          throw new Error("Physical join plan is incompatible with the logical query");

        const executor = new QueryExecutor(database.queryOptions(options));

        if (query.relational) yield* executor.aggregate(context, query as AggregateQuery, source);
        else yield* executor.execute(context, query, source);
      } finally {
        unbindSignal();

        context.close();
        database.finishSnapshot(snapshot);

        options?.onMetrics?.(Object.freeze({ ...context.metrics }));
      }
    })();

    return iterator;
  }

  public async getDocument(
    collection: string,
    id: PrimaryKeyValue,
  ): Promise<DocumentRecord | null> {
    return this.transaction((tx) => tx.getDocument(collection, id));
  }

  public async findByIndex(
    collection: string,
    indexName: string,
    value: IndexScalar | readonly IndexScalar[],
    limit = 100,
  ): Promise<CollectionRow[]> {
    const snapshot = await this.acquireSnapshot();
    const context = this.queryContext(snapshot);
    const memory = this.createMaterializationBudget<CollectionRow>();

    const rows: CollectionRow[] = [];

    try {
      for await (const row of context.scanIndex(collection, indexName, { eq: value, limit })) {
        memory.add(row);
        rows.push(row);
      }

      return rows;
    } finally {
      memory.close();
      context.close();
      this.finishSnapshot(snapshot);
    }
  }

  public async scanCollection(collection: string, limit = 100): Promise<CollectionRow[]> {
    const snapshot = await this.acquireSnapshot();
    const context = this.queryContext(snapshot);

    const memory = this.createMaterializationBudget<CollectionRow>();

    const rows: CollectionRow[] = [];

    try {
      for await (const row of context.scanCollection(collection, { limit })) {
        memory.add(row);
        rows.push(row);
      }

      return rows;
    } finally {
      memory.close();
      context.close();
      this.finishSnapshot(snapshot);
    }
  }

  public async cleanupOwnership(options: Parameters<RecordLockManager["cleanup"]>[0] = {}) {
    this.assertAccess();

    const snapshot = await this.acquireSnapshot();

    const manager = new RecordLockManager(
      this.owners.get(snapshot)!.storage,
      this.keys,
      this.resourceLimits.maxStorageReadBytes,
      this.owners.get(snapshot)!.scope,
    );

    try {
      return await manager.cleanup(options);
    } finally {
      manager.dispose();
      this.finishSnapshot(snapshot);
    }
  }

  public async getCommitStatus(transactionId: string, options: TraversalOptions = {}) {
    options = { ...options };

    this.assertAccess();

    const snapshot = await this.acquireSnapshot();
    const owner = this.owners.get(snapshot)!;

    let budget: TraversalBudget | undefined;
    let manager: RecordLockManager | undefined;

    try {
      budget = new TraversalBudget(owner.storage, options, owner.scope);

      const stored = await budget.storage.get(this.keys.manifestKey);
      const head = this.keys.physical.metadata.decodeControlHead(
        stored?.data ?? this.keys.physical.metadata.encodeManifest(emptyManifest()),
      );

      if (head.outcomeRoot) {
        const table = new OutcomeTable(budget.storage, this.keys, budget.resources);

        try {
          const status = await table.status(head.outcomeRoot, transactionId);

          if (status !== "unknown") return status;
        } finally {
          table.dispose();
        }
      }

      manager = new RecordLockManager(
        budget.storage,
        this.keys,
        this.resourceLimits.maxStorageReadBytes,
        budget.resources,
      );

      const lease = await manager.tables.lease(head.leaseRoot, transactionId);

      if (lease?.outcome === "committed") return "committed" as const;
      if (lease?.outcome === "aborted") return "not_committed" as const;

      if (head.outcomeRoot || head.dataGeneration === "initial") return "unknown" as const;

      return await new RecoveryManager(
        budget.storage,
        this.keys,
        budget.resources,
        budget,
      ).getCommitStatus(transactionId, options);
    } finally {
      manager?.dispose();
      budget?.close();
      this.finishSnapshot(snapshot);
    }
  }

  public async verifyHistory(options: TraversalOptions = {}): Promise<number> {
    options = { ...options };

    const snapshot = await this.acquireSnapshot();

    try {
      return await new RecoveryManager(
        this.owners.get(snapshot)!.storage,
        this.keys,
        this.owners.get(snapshot)!.scope,
      ).verifyHistory(options);
    } finally {
      this.finishSnapshot(snapshot);
    }
  }

  public async verifyHistoryPage(options: HistoryPageOptions = {}): Promise<HistoryPage> {
    options = { ...options };

    const snapshot = await this.acquireSnapshot();
    const owner = this.owners.get(snapshot)!;

    try {
      return await new RecoveryManager(owner.storage, this.keys, owner.scope).verifyHistoryPage(
        options,
      );
    } finally {
      this.finishSnapshot(snapshot);
    }
  }

  public async checkpointHistory(): Promise<string> {
    this.assertAccess();

    if (this.closed) throw new Error("Database is closed");

    if (this.maintenance || this.active.size || this.pendingSnapshotAcquisitions)
      throw new Error("History checkpoint requires exclusive database maintenance");

    const shared = storageCoordination(this.storage);

    if (shared.maintenance || shared.active)
      throw new Error("History checkpoint requires exclusive database maintenance");

    shared.maintenance = true;
    this.maintenance = true;

    const transactionId = randomUUID();

    const locks = new RecordLockManager(
      this.storage,
      this.keys,
      this.resourceLimits.maxStorageReadBytes,
      this.resources,
    );

    try {
      const snapshot = await this.createSnapshot();

      const control = await locks.load();

      if (control.version !== snapshot.storageVersion) throw new TransactionConflictError();

      if (await locks.tables.hasActiveLease(control.head.leaseRoot))
        throw new Error("Checkpoint requires distributed ownership maintenance");

      const recordBytes = this.keys.physical.metadata.encodeCommitRecord({
        format: 1,
        transactionId,
        previous: null,
      });

      const commitHead = this.keys.physical.references.commitKey(transactionId, recordBytes);

      const record = await this.storage.put(commitHead, recordBytes, {
        condition: { type: "if-absent" },
      });

      if (!record.success) throw new Error("Unexpected checkpoint record collision");

      const manifest: Manifest = {
        ...snapshot.manifest,
        transactionId,
        commitHead,
      };

      const outcomes = new OutcomeTable(this.storage, this.keys, this.resources);

      let outcomeRoot: string | null;

      try {
        outcomeRoot = await outcomes.record(control.head.outcomeRoot, transactionId);
      } finally {
        outcomes.dispose();
      }

      let published;

      try {
        published = await publishControlHead(
          this.storage,
          this.keys,
          {
            ...control.head,
            controlRevision: randomUUID(),
            manifest: this.keys.physical.metadata.decodeControlHead(
              this.keys.physical.metadata.encodeManifest(manifest),
            ).manifest,
            dataGeneration: manifest.transactionId,
            outcomeRoot,
          },
          snapshot.storageVersion,
        );
      } catch (cause) {
        throw new CommitOutcomeUnknownError(transactionId, cause);
      }

      if (!published.success) throw new TransactionConflictError();

      return transactionId;
    } finally {
      locks.dispose();
      this.maintenance = false;
      shared.maintenance = false;
    }
  }

  /** @experimental Stop writers through verification. Each call scans up to 100 entries by default. */
  public async rotateEncryptionKey(
    keyId: string,
    options: EncryptionKeyInspectionOptions = {},
  ): Promise<EncryptionKeyRotationResult> {
    this.assertAccess();
    options = { ...options };
    this.validateKeyScan(keyId, options);
    if (!this.#fieldEncryption?.hasKey(keyId)) throw new Error("Missing field encryption key");
    if (this.#fieldEncryption.isActiveKey(keyId))
      throw new Error("Rotation requires a source key distinct from the active key");
    if (!this.storage.verifyExclusiveOwnership)
      throw new Error("Key rotation requires verified exclusive storage ownership");

    const shared = storageCoordination(this.storage);
    const check = () => {
      options.signal?.throwIfAborted();
      if (this.closed) throw new Error("Database is closed");
      if (
        shared.maintenance ||
        shared.active ||
        this.maintenance ||
        this.pendingSnapshotAcquisitions ||
        this.active.size
      )
        throw new Error("Key rotation requires exclusive database maintenance");
    };
    check();
    await this.storage.verifyExclusiveOwnership();
    check();
    this.maintenance = shared.maintenance = true;
    try {
      return await this.executeTransaction<EncryptionKeyRotationResult>(
        async (tx) => {
          tx[PHYSICAL_MAINTENANCE]();
          const rotation = { tx, rotatedFields: 0 };
          const report = await this.scanFieldKeys(keyId, options, tx.snapshot, rotation);
          await this.storage.verifyExclusiveOwnership!();
          tx.signal.throwIfAborted();
          if (shared.active !== 1)
            throw new Error("Key rotation lost exclusive database maintenance");
          const { rotatedFields } = rotation;
          if (!report.complete)
            return {
              rotatedFields,
              complete: false,
              continuation: report.continuation,
              references: null,
            };
          if (report.defaultFields)
            throw new Error("Key rotation verification found remaining default fields");
          return { rotatedFields, complete: true, continuation: null, references: report };
        },
        undefined,
        undefined,
        { signal: options.signal },
        true,
      );
    } finally {
      this.maintenance = shared.maintenance = false;
    }
  }

  /** @experimental Inspects field encryption dependencies in the current snapshot. */
  public async inspectEncryptionKeyReferences(
    keyId: string,
    options: EncryptionKeyInspectionOptions = {},
  ): Promise<EncryptionKeyReferenceReport> {
    options = { ...options };
    this.validateKeyScan(keyId, options);
    const snapshot = await this.acquireSnapshot("snapshot");
    try {
      return await this.scanFieldKeys(keyId, options, snapshot);
    } finally {
      this.finishSnapshot(snapshot);
    }
  }

  private validateKeyScan(keyId: string, options: EncryptionKeyInspectionOptions): void {
    if (typeof keyId !== "string" || !keyId.trim())
      throw new TypeError("Invalid encryption key ID");
    const { maxRecords } = options;
    if (
      maxRecords !== undefined &&
      (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > 10000)
    )
      throw new RangeError("Invalid inspection record limit");
    options.signal?.throwIfAborted();
  }

  private async scanFieldKeys(
    keyId: string,
    options: EncryptionKeyInspectionOptions,
    snapshot: Snapshot,
    rotation?: { readonly tx: Transaction; rotatedFields: number },
  ): Promise<EncryptionKeyReferenceReport> {
    const { maxRecords = rotation ? 100 : undefined, continuation } = options;
    const owner = this.owners.get(snapshot)!;
    const signal = options.signal ? AbortSignal.any([owner.signal, options.signal]) : owner.signal;
    const budget = new TraversalBudget(owner.storage, { ...options, signal }, owner.scope);
    try {
      budget.check();
      const primary = new PrimaryIndex(budget.storage, this.keys);
      const { primaryRoot, catalog, transactionId } = snapshot.manifest;
      const isActiveKey = this.#fieldEncryption?.isActiveKey(keyId) ?? false;
      const resources = budget.resources;
      const binding = (generation = transactionId) => {
        // Escaped snapshot JSON, its UTF-8 encoding and the UTF-16 lookup ID.
        const reservation = resources.reserve({
          workingBytes:
            (6 * (generation.length + (primaryRoot?.length ?? 0)) + 9) * 3 + 2 * keyId.length,
        });
        try {
          const snapshotBinding = createHash("sha256")
            .update(JSON.stringify([generation, rotation ? null : primaryRoot]))
            .update(keyId, "utf16le")
            .digest("hex");
          return (
            this.#fieldEncryption?.inspectionBinding(snapshotBinding, resources) ?? snapshotBinding
          );
        } finally {
          reservation.release();
        }
      };
      const position =
        continuation === undefined
          ? undefined
          : decodeInspectionCursor(
              continuation,
              binding,
              this.cursorEncryption,
              this.keys.namespace,
              resources,
              !!rotation,
            );
      const phase = rotation ? (position?.phase ?? "rewrite") : undefined;
      if (position?.after) {
        // Keep the decoded key and its UTF-8 scan boundary charged for the traversal.
        budget.retain(position.after.length * 2 + Buffer.byteLength(position.after) + 64);
        this.keys.validateIndexEntryKey(position.after);
      }
      let schemaReferences = 0;
      for (const schema of catalog.values()) {
        budget.check();
        for (const [, field] of encryptedFields(schema))
          if (field.encrypted!.keyId === keyId) schemaReferences++;
      }
      const totals = {
        defaultFields: position?.defaultFields ?? 0,
        explicitFields: position?.explicitFields ?? 0,
      };
      let processed = 0;
      let after: string | undefined;
      // A write publishes tx.id. An empty commit retains the snapshot generation.
      const resume = (boundary: string, nextPhase = phase): EncryptionKeyReferenceReport => {
        const next = encodeInspectionCursor(
          { ...totals, after: boundary, ...(nextPhase && { phase: nextPhase }) },
          () => binding(rotation?.rotatedFields ? rotation.tx.id : transactionId),
          this.cursorEncryption,
          this.keys.namespace,
          resources,
        );
        budget.check();
        return { ...totals, schemaReferences, isActiveKey, complete: false, continuation: next };
      };
      for await (const { key, ref } of primary.scanReferences(primaryRoot, {
        ...(position?.after && { gt: new TextEncoder().encode(position.after) }),
        signal: budget.signal,
      })) {
        budget.reference(ref, 0, false);
        // Look ahead in the index without reading or consuming the next document.
        if (processed === maxRecords && after !== undefined) return resume(after);
        processed++;
        after = key;
        const parsed = parseRecordKey(key);
        if (!parsed) continue;
        const schema = catalog.get(parsed.collection);
        if (!schema) throw new Error(`Snapshot is missing collection schema: ${parsed.collection}`);
        if (!encryptedFields(schema).length) continue;
        if (!this.#fieldEncryption) throw new Error("Missing field encryption key");
        const read = snapshotRecordOptions(schema, this.resourceLimits);
        const bytes = await primary.readObject(ref, { ...read, resources });
        budget.check();
        const retained = resources.reserve({ workingBytes: bytes.byteLength });
        try {
          const document = this.keys.physical.records.decode(
            bytes,
            read.maxDocumentBytes,
            read.decoding,
            resources,
          );
          const memory = new FieldMemory(resources, this.resourceLimits.maxDocumentDepth);
          try {
            if (rotation && phase === "rewrite") {
              const changed = rotateFieldKey(
                this.#fieldEncryption,
                memory,
                schema,
                key,
                document,
                keyId,
              );
              if (changed) {
                if (recordKey(schema.name, parsed.id) !== key)
                  throw new Error("Invalid rotation record key");
                await rotation.tx[ROTATE_FIELD_KEY](schema.name, parsed.id, document);
                rotation.rotatedFields += changed;
              }
              continue;
            }
            const count = countFieldKeyReferences(
              this.#fieldEncryption,
              memory,
              schema,
              key,
              document,
              keyId,
            );
            totals.defaultFields += count.defaultFields;
            totals.explicitFields += count.explicitFields;
          } finally {
            memory.release();
          }
        } finally {
          retained.release();
        }
      }
      budget.check();
      if (phase === "rewrite") return resume("", "verify");
      return {
        ...totals,
        schemaReferences,
        isActiveKey,
        complete: true,
        continuation: null,
      };
    } finally {
      budget.close();
    }
  }

  public async verifyIntegrity(options: TraversalOptions = {}): Promise<{
    objects: number;
    nodes: number;
    indexes: number;
    commits: number;
  }> {
    return this.verifyPhysicalIntegrity(options);
  }

  private async verifyPhysicalIntegrity(
    options: TraversalOptions = {},
    administrative = false,
  ): Promise<{ objects: number; nodes: number; indexes: number; commits: number }> {
    options = { ...options };
    const snapshot = await this.acquireSnapshot("snapshot", undefined, administrative);

    const owner = this.owners.get(snapshot)!;

    let verification: TraversalBudget | undefined;

    try {
      verification = new TraversalBudget(owner.storage, options, owner.scope);

      const storage = verification.storage;

      await this.keys.physical.verifyCatalog?.(snapshot.manifest, {
        storage,
        resources: owner.scope,
        signal: verification.signal,
      });

      const primary = new PrimaryIndex(storage, this.keys);
      const scanner = new ManifestReachabilityScanner(this.keys, storage);
      const nodes = new BPlusTreeNodeStore(storage, this.keys);

      const retained = owner.scope.reserve({
        workingBytes: options.maxWorkingBytes ?? 32 * 1024 * 1024,
      });

      const reachable = await scanner.scan(snapshot, { ...options, signal: verification.signal });

      let objectsCount = 0;
      let nodesCount = 0;

      for (const ref of reachable)
        if (ref.startsWith(this.keys.objectPrefix)) {
          const bytes = await primary.readObject(ref);
          await this.keys.physical.records.verifyStored?.(ref, bytes, {
            storage,
            resources: owner.scope,
            signal: verification.signal,
          });
          objectsCount++;
        } else if (
          this.keys.physical.references.auxiliaryPrefixes?.some((prefix) => ref.startsWith(prefix))
        ) {
          if (!this.keys.physical.codec.layouts) continue;
          const value = await storage.get(ref, {
            signal: verification.signal,
            maxBytes: this.resourceLimits.maxStorageReadBytes,
          });
          if (!value) throw new Error("Missing physical catalog object");
          this.keys.physical.references.verifyAuxiliary!(ref, value.data);
          objectsCount++;
        } else {
          this.keys.physical.references.validateIndexNodeKey(ref);
          await nodes.read(ref);
          nodesCount++;
        }

      const checker = new IndexConsistencyChecker(storage, this.keys);

      const indexes = await checker.verify(
        snapshot.manifest,
        { ...options, signal: verification.signal },
        owner.scope,
      );

      retained.release();

      const commits = await new RecoveryManager(storage, this.keys, owner.scope).verifyHistory({
        ...options,
        signal: verification.signal,
      });

      return {
        objects: objectsCount,
        nodes: nodesCount,
        indexes,
        commits,
      };
    } finally {
      verification?.close();
      this.finishSnapshot(snapshot);
      if (administrative && !owner.isDisposed) await owner.whenDisposed();
    }
  }

  public async collectGarbage(
    storage: StorageDriver,
    options: GarbageCollectionOptions = {},
  ): Promise<GarbageCollectionReport> {
    this.assertAccess();
    const started = performance.now();

    this.metrics.garbageCollections++;

    if (storage != this.storage) throw new Error("GC driver must match database storage");

    if (options.dryRun === false && options.exclusiveMaintenance !== true)
      throw new Error(
        "Deletion requires explicit exclusive maintenance intent and verified driver ownership",
      );

    if (options.dryRun === false && !this.storage.verifyExclusiveOwnership)
      throw new Error(
        "Destructive GC is unsupported without verified single-owner storage; use dry-run",
      );

    const control = await new RecordLockManager(
      this.storage,
      this.keys,
      this.resourceLimits.maxStorageReadBytes,
    ).load();

    if (
      options.dryRun === false &&
      (control.head.lockRoot !== null || control.head.leaseRoot !== null)
    )
      throw new Error("Destructive GC requires quiescent ownership maintenance");

    if (this.maintenance) throw new Error("Maintenance already active");

    this.maintenance = true;

    try {
      if (options.dryRun == false && (this.active.size > 0 || this.pendingSnapshotAcquisitions > 0))
        throw new Error("Active transactions or pending snapshots prevent GC");

      const gc = new GarbageCollector(
        this.storage,
        this.keys,
        () => [...this.active],
        new ManifestReachabilityScanner(this.keys, this.storage),
        this.resources,
      );

      return await gc.collect(options);
    } finally {
      this.metrics.garbageCollectionDurationMs += performance.now() - started;
      this.maintenance = false;
    }
  }

  private finishSnapshot(snapshot: Snapshot): void {
    this.owners.get(snapshot)?.finish();
  }

  private queryContext(snapshot: Snapshot): QueryContext {
    const owner = this.owners.get(snapshot)!;

    let context: QueryContext;

    const abort = () => context.cancel(owner.signal.reason);

    try {
      context = new QueryContext(owner.storage, snapshot, this.keys, {
        resources: owner.scope,
        limits: this.resourceLimits,
        assertAccess: () => {
          this.assertAccess();
          owner.assertActive();
        },
        onPendingCleanup: (promise) => owner.holdCleanup(promise),
        onCleanupFailure: (error) => {
          if (this.cleanupFailures.length < 16)
            this.cleanupFailures.push(
              new Error("Deferred query cleanup failed; inspect storage health"),
            );
        },
        onClose: () => {
          owner.signal.removeEventListener("abort", abort);
          owner.finish();
        },
      });
      this.#fieldEncryption?.bind(context);
    } catch (error) {
      owner.finish();
      throw error;
    }

    owner.signal.addEventListener("abort", abort, { once: true });

    if (owner.signal.aborted) abort();

    return context;
  }

  private releaseSnapshot(snapshot: Snapshot, tx: Transaction): void {
    tx.close();
    this.finishSnapshot(snapshot);
  }

  private queryOptions(options?: QueryExecutorOptions): QueryExecutorOptions {
    return {
      ...options,
      cursorEncryption: this.cursorEncryption,
      cursorNamespace: this.keys.namespace,
    };
  }

  private bindSignal(context: QueryContext, signal?: AbortSignal): () => void {
    if (!signal) return () => {};

    const cancel = () => context.cancel(signal.reason ?? new Error("Query cancelled"));

    if (signal.aborted) throw signal.reason ?? new Error("Query cancelled");
    else signal.addEventListener("abort", cancel, { once: true });

    return () => signal.removeEventListener("abort", cancel);
  }

  private isOperator(
    value: QueryOperator | QueryExecutorOptions | undefined,
  ): value is QueryOperator {
    return value != null && typeof (value as QueryOperator).execute == "function";
  }

  private async acquireSnapshot(
    kind: "transaction" | "query" | "snapshot" = "snapshot",
    initialSnapshot?: Snapshot,
    administrative = false,
  ): Promise<Snapshot> {
    this.assertAccess();
    if (this.closed) throw new Error("Database is closed");

    if (!administrative && (this.maintenance || storageCoordination(this.storage).maintenance))
      throw new Error("Database is in exclusive maintenance mode");

    const scope = this.resources.child({
      workingBytes:
        kind == "query"
          ? this.resourceLimits.maxQueryWorkingBytes
          : this.resourceLimits.maxTransactionWorkingBytes,
    });

    try {
      scope.reserve({ snapshots: 1 });
    } catch (error) {
      scope.close();
      throw error;
    }

    const shared = storageCoordination(this.storage);

    shared.active++;

    let snapshot: Snapshot | undefined;

    const owner = new OperationOwner(
      scope,
      this.storage,
      Math.min(
        this.resourceLimits.maxSnapshotLifetimeMs,
        kind == "transaction"
          ? this.resourceLimits.maxTransactionDurationMs
          : kind == "query"
            ? this.resourceLimits.maxQueryDurationMs
            : this.resourceLimits.maxSnapshotLifetimeMs,
      ),
      () => {
        if (snapshot) {
          this.active.delete(snapshot);
          this.owners.delete(snapshot);
          shared.snapshots.delete(snapshot);
        }

        shared.active--;
        this.operations.delete(owner);

        if (!this.operations.size) for (const resolve of [...this.drainWaiters]) resolve();
        this.pumpStatistics();
      },
      this.resourceLimits.maxStorageReadBytes,
    );

    this.operations.add(owner);
    this.pendingSnapshotAcquisitions++;

    try {
      const admission = await owner.wait(
        this.keys.physical.admit?.({
          storage: owner.storage,
          resources: owner.scope,
          signal: owner.signal,
        }) ?? Promise.resolve(undefined),
      );
      const stored = initialSnapshot
        ? null
        : admission?.kind === "initialized"
          ? admission.manifest
          : await owner.wait(owner.storage.get(this.keys.manifestKey));

      if ((!administrative && this.maintenance) || this.closed)
        throw new Error("Database is not accepting snapshots");

      snapshot =
        initialSnapshot ??
        (stored == null
          ? { manifest: emptyManifest(), storageVersion: null }
          : {
              manifest: this.keys.physical.metadata.decodeManifest(stored.data),
              storageVersion: stored.version,
            });

      scope.reserve({
        workingBytes:
          estimateBytes(
            [...snapshot.manifest.catalog],
            this.resourceLimits.maxTransactionWorkingBytes,
            this.resourceLimits.maxDocumentDepth + 8,
          ) +
          estimateBytes(
            [...snapshot.manifest.indexRoots],
            this.resourceLimits.maxTransactionWorkingBytes,
            this.resourceLimits.maxDocumentDepth + 4,
          ),
      });

      for (const schema of snapshot.manifest.catalog.values())
        requireFieldKeys(schema, this.#fieldEncryption);
      this.active.add(snapshot);
      shared.snapshots.add(snapshot);
      this.owners.set(snapshot, owner);

      this.keys.physical.captureSnapshot?.(snapshot.manifest);
      await this.ensureStatisticsLoaded(snapshot);

      return snapshot;
    } catch (error) {
      owner.finish();
      if (administrative && shared.maintenance && !owner.isDisposed) await owner.whenDisposed();
      throw error;
    } finally {
      this.pendingSnapshotAcquisitions--;
    }
  }

  public getMetrics(): DuraxisMetrics {
    return {
      ...this.metrics,
      mutations: { ...this.metrics.mutations },
      concurrency: { ...this.concurrencyMetrics },
      resources: this.resources.metrics(),
      physicalMaintenance: this.getPhysicalMaintenanceStatus(),
      ...(this.keys.physical.diagnostics ? { physical: this.keys.physical.diagnostics() } : {}),
      ...(this.storage.getMetrics ? { storage: this.storage.getMetrics() } : {}),
    };
  }

  public close(
    options: { readonly closeStorage?: boolean; readonly timeoutMs?: number } = {},
  ): Promise<void> {
    if (this.closePromise) return this.closePromise;

    this.closed = true;
    if (this.physicalMaintenanceTimer) clearTimeout(this.physicalMaintenanceTimer);
    this.physicalMaintenanceTimer = undefined;
    this.physicalMaintenanceQueue.clear();
    this.physicalMaintenanceActive?.abort(
      new OperationCancelledError("Physical maintenance is shutting down"),
    );
    this.maintenanceCancellation.abort(
      new OperationCancelledError("Statistics maintenance is shutting down"),
    );

    this.statisticsQueue.clear();

    for (const cancellation of this.lazyCancellations)
      cancellation.abort(new Error("Database is shutting down"));

    const timeout = options.timeoutMs ?? 30_000;

    if (!Number.isSafeInteger(timeout) || timeout < 1)
      return Promise.reject(new RangeError("Invalid shutdown deadline"));

    this.closePromise = (async () => {
      for (const owner of this.operations)
        owner.cancel(new OperationCancelledError("Database is shutting down"));

      if (this.operations.size || this.lazyCancellations.size)
        await new Promise<void>((resolve, reject) => {
          const complete = () => {
            if (this.operations.size || this.lazyCancellations.size) return;
            clearTimeout(timer);
            this.drainWaiters.delete(complete);
            resolve();
          };

          const timer = setTimeout(() => {
            this.drainWaiters.delete(complete);
            reject(
              new OperationCancelledError(
                `Shutdown deadline exceeded; ${this.operations.size} operations still protect storage. Storage was not closed`,
              ),
            );
          }, timeout);

          this.drainWaiters.add(complete);

          if (!this.operations.size) complete();
        });

      await this.maintenanceTask;
      await Promise.allSettled([...this.analysisTasks.values()]);

      this.queryPlanning.close();
      this.#fieldEncryption?.close();
      this.keys.physical.close?.();
      this.maintenanceReservation.release();

      if (options.closeStorage) await this.storage.close?.();

      if (this.storage.capabilities?.singleRuntime)
        storageCoordination(this.storage).runtimeOwned = false;

      if (this.cleanupFailures.length)
        throw new AggregateError(this.cleanupFailures.splice(0), "Deferred query cleanup failed");
    })();

    this.closePromise.catch(() => {
      this.closePromise = undefined;
    });

    return this.closePromise;
  }

  private async createSnapshot(): Promise<Snapshot> {
    const stored = await this.storage.get(this.keys.manifestKey);

    return stored == null
      ? {
          manifest: emptyManifest(),
          storageVersion: null,
        }
      : {
          manifest: this.keys.physical.metadata.decodeManifest(stored.data),
          storageVersion: stored.version,
        };
  }
}
