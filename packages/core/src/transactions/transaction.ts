import type { StorageKeyManager } from "../security/storage-key-manager.js";
import {
  normalizePhysicalStorage,
  type PublicStorageContext,
} from "../physical/public-boundary.js";
import { standalonePhysicalStorage } from "../physical/public-boundary.js";
import { explainPhysicalPlan } from "../query/planner/explain.js";
import type { ExplainResult } from "../query/planner/physical-plan.js";
import type { AggregateQuery, RelationalRow } from "../query/model/relational.js";
import { types } from "node:util";
import { ForeignKeyManager } from "../relations/foreign-key-manager.js";
import { PreparedWrites } from "../resources/prepared-writes.js";
import type { MutationMetrics } from "../mutations/mutation-metrics.js";
import { IndexRequiredError } from "../query/planner/access-policy.js";
import type { AccessPolicy } from "../query/model/query.js";
import { executeMutation } from "../mutations/mutation-executor.js";
import type {
  BatchInput,
  BatchUpdate,
  BatchDelete,
  RecordSelector,
  MutationOptions,
  BatchMutationOptions,
  MutationResult,
} from "../mutations/mutation.types.js";
import type { QueryPredicate } from "../query/model/query.js";
import { explainMutationPlan } from "../mutations/mutation-explain.js";
import type {
  ConcurrencyObserver,
  ConcurrencyMetrics,
} from "../concurrency/record-lock-manager.js";
import {
  assertLockOptions,
  TransactionConcurrency,
  LockUnavailableError,
  type LockOptions,
} from "../concurrency/record-lock-manager.js";
import type { TransactionOwnership } from "../concurrency/record-lock-manager.js";
import { PrimaryIndex } from "../indexes/primary/primary-index.js";
import { TransactionConflictError } from "../errors/transaction-conflict.error.js";
import { PrimaryKeyCodec, type PrimaryKeyValue } from "../generation/primary-key.js";
import {
  generateOwnedDocumentValues,
  jsonValuesEqual,
  captureDocumentInput,
  validateJsonValue,
} from "../generation/generated-value.js";
import {
  primaryColumn,
  primaryType,
  validateCollection,
} from "../catalog/collection-schema-model.js";
import type { CursorKeyring } from "../query/model/cursor.js";
import { randomUUID } from "node:crypto";
import {
  ResourceScope,
  resourceLimits,
  estimateBytes,
  ResourceExhaustedError,
  OperationCancelledError,
  materialize,
  type ResourceLimits,
  type ResourceReservation,
} from "../resources/resource-manager.js";
import type { StorageDriver } from "@duraxis/storage";

import type { Snapshot } from "../commit/metadata-models.js";
import { ManifestSnapshotReader, ImmutableSnapshotCache } from "../snapshots/snapshot-reader.js";
import type { PhysicalStorageContext } from "../physical/contracts/physical-storage-context.js";
import { FieldEncryption } from "../security/field-encryption.js";
import {
  encryptedFields,
  encryptDocument,
  FieldMemory,
  previousValues,
  requireFieldKeys,
  storedSchema,
  visibleDocument,
} from "../security/encrypted-document.js";
import { TransactionStateError } from "../errors/transaction-state.error.js";

import {
  RECORD_PREFIX,
  collectionDefaultWorkingBytes,
  collectionSchemaSignature,
  validateCollectionList,
  normalizeOwnedDocument,
  measureDocumentEncoding,
  normalizeCollection,
  fieldDefinition,
  recordKey,
  parseRecordKey,
  indexedValue,
  type CollectionDefinition,
  type SecondaryIndexDefinition,
  type DocumentRecord,
} from "../catalog/collection-schema-model.js";
import { encodeIndexKey } from "../indexes/bptree/bptree-keys.js";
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
import { PlanCompiler } from "../query/planner/plan-compiler.js";

export const SCHEMA_TRANSFORMATION = Symbol("Duraxis administrative schema transformation");
export const TRANSACTION_COMMIT_STORAGE = Symbol("Duraxis internal commit storage");
/** @internal */
export const PHYSICAL_REWRITE = Symbol("Duraxis physical record rewrite");
export const ROTATE_FIELD_KEY = Symbol("Duraxis field key rotation");
/** @internal */
export const PHYSICAL_IMPORT = Symbol("Duraxis physical migration import");
/** @internal */
export const PHYSICAL_IMPORT_SEQUENCES = Symbol("Duraxis physical sequence import");
/** @internal */
export const PHYSICAL_REORGANIZATION = Symbol("Duraxis physical index reorganization");
/** @internal */
export const PHYSICAL_RECORD_POLICY = Symbol("Duraxis physical record policy");
/** @internal */
export const PHYSICAL_MAINTENANCE = Symbol("Duraxis physical maintenance task");

export interface DocumentWriteResult {
  readonly id: PrimaryKeyValue;
  readonly document: DocumentRecord;
}

export type TransactionState =
  | "INITIALIZED"
  | "ACQUIRING_LOCK"
  | "ACTIVE"
  | "PREPARING"
  | "COMMITTING"
  | "COMMITTED"
  | "ABORTED"
  | "UNKNOWN";

export type PendingWrite =
  | {
      readonly type: "put";
      readonly data: Uint8Array;
    }
  | {
      readonly type: "delete";
    };

export interface PreparedTransaction {
  /** @internal */
  readonly physicalRecordPolicies?: ReadonlyMap<string, "compact" | "grouped" | "selective">;
  /** @internal */
  readonly physicalReorganization?: {
    readonly index: string;
    readonly policy: import("../indexes/bptree/bptree-node.js").BPlusTreeOptions;
    readonly maxEntries: number;
    readonly maxBytes: number;
    readonly maxWorkingBytes?: number;
    readonly at: number;
  };
  /** @internal */
  readonly recreatedCollections?: ReadonlySet<string>;
  readonly snapshot: Snapshot;
  readonly writes: ReadonlyMap<string, PendingWrite>;
  readonly schemaChanges: ReadonlyMap<string, CollectionDefinition | null>;
}

function mapsEqual<T>(
  before: ReadonlyMap<string, T> | undefined,
  after: ReadonlyMap<string, T> | undefined,
): boolean {
  return (
    (before?.size ?? 0) === (after?.size ?? 0) &&
    [...(before ?? [])].every(([key, value]) => after?.get(key) === value)
  );
}

function catalogsEqual(
  before: ReadonlyMap<string, CollectionDefinition>,
  after: ReadonlyMap<string, CollectionDefinition>,
): boolean {
  return (
    before.size === after.size &&
    [...before].every(
      ([name, schema]) =>
        collectionSchemaSignature(schema) === collectionSchemaSignature(after.get(name)),
    )
  );
}

function cloneSchema(schema: CollectionDefinition): CollectionDefinition {
  return normalizeCollection(schema);
}

function cloneSnapshot(snapshot: Snapshot): Snapshot {
  const source = snapshot.manifest;

  return {
    storageVersion: snapshot.storageVersion,
    manifest: {
      ...(source.physicalLayouts ? { physicalLayouts: new Map(source.physicalLayouts) } : {}),
      ...(source.physicalLineages ? { physicalLineages: new Map(source.physicalLineages) } : {}),
      ...(source.physicalMaintenance
        ? { physicalMaintenance: new Map(source.physicalMaintenance) }
        : {}),
      ...(source.physicalCodecIdentity
        ? { physicalCodecIdentity: source.physicalCodecIdentity }
        : {}),
      format: source.format,
      transactionId: source.transactionId,
      commitHead: source.commitHead,
      primaryRoot: source.primaryRoot,
      indexRoots: new Map(source.indexRoots),
      catalog: new Map([...source.catalog].map(([name, schema]) => [name, cloneSchema(schema)])),
    },
  };
}

export class Transaction {
  private readonly keys: PhysicalStorageContext;
  private readonly recreatedCollections = new Set<string>();
  private physicalReorganization?: NonNullable<PreparedTransaction["physicalReorganization"]>;
  private readonly physicalRecordPolicies = new Map<string, "compact" | "grouped" | "selective">();
  private physicalMaintenanceTask = false;
  /** @internal */
  public [PHYSICAL_MAINTENANCE](): void {
    this.physicalMaintenanceTask = true;
  }
  /** @internal */
  public [PHYSICAL_RECORD_POLICY](
    collection: string,
    policy: "compact" | "grouped" | "selective",
  ): void {
    this.requireCollection(collection);
    this.predicateObserved = true;
    this.physicalRecordPolicies.set(collection, policy);
  }
  /** @internal */
  public [PHYSICAL_REORGANIZATION](
    request: NonNullable<PreparedTransaction["physicalReorganization"]>,
  ): void {
    this.assertActive();
    this.predicateObserved = true;
    this.physicalReorganization = request;
  }
  /** @internal */
  public get isPhysicalMaintenanceCommit(): boolean {
    return (
      this.physicalMaintenanceTask ||
      this.physicalReorganization !== undefined ||
      this.physicalRecordPolicies.size > 0
    );
  }
  public [TRANSACTION_COMMIT_STORAGE](): StorageDriver {
    this.assertActive();
    return this.storage;
  }
  private indexedMutationValue = false;
  public get requiresIndexedMutations(): boolean {
    return this.indexedMutationValue;
  }
  private ownershipValue?: TransactionOwnership;

  public get ownership(): TransactionOwnership | undefined {
    return this.ownershipValue;
  }

  private readonly lockedRecords = new Set<string>();

  private lockQueue: Promise<unknown> = Promise.resolve();
  private pendingLocks = 0;
  private preparationReservation?: ResourceReservation;

  private readonly immutableCache: ImmutableSnapshotCache;
  public readonly id: string;
  public readonly concurrency: TransactionConcurrency;

  private readonly pendingCleanup = new Set<Promise<unknown>>();
  private readonly localCancellation = new AbortController();

  public readonly signal: AbortSignal;
  public readonly resources: ResourceScope;
  public readonly limits: Readonly<ResourceLimits>;

  private readonly writeReservations = new Map<string, ResourceReservation>();
  private readonly schemaReservations = new Map<string, ResourceReservation>();

  private readonly writes = new Map<string, PendingWrite>();
  private readonly encodedWriteTimings = new WeakMap<
    Uint8Array,
    { collection: string; codecMs: number }
  >();
  private readonly physicalWriteObservations = new Map<
    string,
    { collection: string; bytes: number; codecMs: number }
  >();
  private catalogObserved = false;
  private readonly observedCollections = new Set<string>();
  private readonly schemas = new Map<string, CollectionDefinition | null>();

  private snapshotValue?: Snapshot;

  private get capturedSnapshot(): Snapshot {
    if (!this.snapshotValue) throw new TransactionStateError("Transaction is closed");
    return this.snapshotValue;
  }

  private set capturedSnapshot(value: Snapshot) {
    this.snapshotValue = value;
  }

  private readerValue?: ManifestSnapshotReader;

  private get reader(): ManifestSnapshotReader {
    if (!this.readerValue) throw new TransactionStateError("Transaction is closed");
    return this.readerValue;
  }

  private set reader(value: ManifestSnapshotReader) {
    this.readerValue = value;
  }

  private readonly initializedSequences = new Set<string>();
  private readonly reintroducedSequences = new Set<string>();
  private readonly observedKeys = new Set<string>();

  private predicateObserved = false;
  private documentQueue: Promise<void> = Promise.resolve();
  private stateValue: TransactionState = "ACTIVE";
  private pendingReads = 0;

  private readonly readWaiters: Array<() => void> = [];
  private readonly queryContexts = new Set<QueryContext>();
  private readonly planner = new RuleBasedPlanner();
  private readonly queryPlanning: QueryPlanningService;
  private readonly planCompiler = new PlanCompiler();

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
  /** @internal */
  constructor(
    storage: StorageDriver,
    snapshot: Snapshot,
    keys?: PublicStorageContext,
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
  public constructor(
    private readonly storage: StorageDriver,
    public snapshot: Snapshot,

    keys: PublicStorageContext = standalonePhysicalStorage(),
    private readonly cursorKeyring?: CursorKeyring,

    public parentResources?: ResourceScope,
    limits: ResourceLimits = resourceLimits(),

    private readonly operationSignal?: AbortSignal,
    private readonly onPublication?: () => void,
    private readonly assertAccessScope?: () => void,

    private readonly runtimeHooks: {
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
    } = {},
  ) {
    keys = normalizePhysicalStorage(keys);
    this.keys = keys;
    this.id = runtimeHooks.transactionId ?? randomUUID();
    this.concurrency = runtimeHooks.concurrency ?? TransactionConcurrency.OPTIMISTIC;

    this.ownershipValue = runtimeHooks.ownership
      ? Object.freeze({ ...runtimeHooks.ownership })
      : undefined;

    this.signal = operationSignal
      ? AbortSignal.any([operationSignal, this.localCancellation.signal])
      : this.localCancellation.signal;

    this.limits = limits;

    this.resources = (parentResources ?? new ResourceScope({})).child({
      workingBytes: limits.maxTransactionWorkingBytes,
      writes: limits.maxPendingWrites,
      writeBytes: limits.maxPendingWriteBytes,
    });

    this.resources.reserve({ transactions: 1 });
    this.queryPlanning =
      runtimeHooks.queryPlanning ??
      new QueryPlanningService(undefined, this.resources, undefined, () => keys.physical.metadata);
    this.resources.reserve({
      workingBytes: estimateBytes(
        [...snapshot.manifest.catalog],
        this.limits.maxTransactionWorkingBytes,
        this.limits.maxDocumentDepth + 8,
      ),
    });

    this.immutableCache = new ImmutableSnapshotCache(
      storage,
      keys,
      this.resources,
      Math.min(4 * 1024 * 1024, limits.maxTransactionWorkingBytes),
    );
    this.storage = this.immutableCache.storage;
    this.capturedSnapshot = cloneSnapshot(snapshot);
    this.reader = new ManifestSnapshotReader(
      this.storage,
      this.capturedSnapshot,
      keys,
      this.limits,
    );
  }

  public get expectedStorageVersion(): string | null {
    this.assertActive();
    return this.capturedSnapshot.storageVersion;
  }

  public get hasChanges(): boolean {
    this.assertActive();
    return (
      this.writes.size + this.schemas.size > 0 ||
      this.physicalReorganization !== undefined ||
      this.physicalRecordPolicies.size > 0
    );
  }

  public get state(): TransactionState {
    return this.stateValue;
  }

  public get hasPendingReads(): boolean {
    return this.pendingReads != 0;
  }

  public async get(key: string): Promise<Uint8Array | null> {
    this.assertActive();
    this.validateKey(key);
    this.pendingReads++;

    try {
      const pending = this.writes.get(key);

      if (pending)
        return pending.type == "delete" ? null : this.keys.physical.records.copyBytes(pending.data);

      this.observeKey(key);
      const result = await this.reader.get(key);
      this.assertActive();

      return result;
    } catch (error) {
      if (
        this.stateValue != "ACTIVE" &&
        !this.operationSignal?.aborted &&
        error instanceof OperationCancelledError
      )
        throw new TransactionStateError("Transaction is no longer active");

      throw error;
    } finally {
      this.pendingReads--;
      if (this.pendingReads == 0) for (const resolve of this.readWaiters.splice(0)) resolve();
    }
  }

  public put(key: string, data: Uint8Array): void {
    this.assertActive();
    this.validateKey(key);

    if (key.startsWith(RECORD_PREFIX)) throw new Error("Reserved internal collection key");

    this.stagePut(key, data);
  }

  public delete(key: string): void {
    this.assertActive();
    this.validateKey(key);

    if (key.startsWith(RECORD_PREFIX)) throw new Error("Reserved internal collection key");

    this.stageDelete(key);
  }

  public defineCollection(definition: CollectionDefinition): void {
    this.assertActive();
    definition = this.normalizeSchemaInput(definition);

    if (this.schemas.get(definition.name) === null)
      throw new Error("Cannot recreate a dropped collection in the same transaction");
    if (this.collection(definition.name))
      throw new Error(`Collection already exists: ${definition.name}`);

    this.stageSchema(definition.name, definition);
  }

  public defineCollections(definitions: readonly CollectionDefinition[]): void {
    this.assertActive();

    const size = estimateBytes(
      definitions,
      this.limits.maxTransactionWorkingBytes,
      this.limits.maxDocumentDepth + 5,
    );

    const memory = this.resources.reserve({ workingBytes: size * 4 });

    try {
      validateCollectionList(definitions);

      const normalized: CollectionDefinition[] = [];

      for (let index = 0; index < definitions.length; index++)
        normalized.push(normalizeCollection(definitions[index]!, this.limits));

      definitions = normalized;

      const names = new Set<string>();

      for (const definition of definitions) {
        requireFieldKeys(definition, FieldEncryption.forOperation(this));
        if (
          names.has(definition.name) ||
          this.schemas.has(definition.name) ||
          this.collection(definition.name)
        )
          throw new Error("Collection already exists: " + definition.name);

        names.add(definition.name);
      }

      for (const definition of definitions) this.stageSchema(definition.name, definition);
    } finally {
      memory.release();
    }
  }

  public getCollectionDefinitions(): readonly CollectionDefinition[] {
    this.assertActive();
    this.catalogObserved = true;

    const catalog = new Map(this.capturedSnapshot.manifest.catalog);

    for (const [name, schema] of this.schemas) {
      if (schema == null) catalog.delete(name);
      else catalog.set(name, schema);
    }

    return [...catalog.values()].map(cloneSchema);
  }

  public alterCollection(name: string, definition: CollectionDefinition): void {
    this.assertActive();

    definition = this.normalizeSchemaInput(definition);

    const previous = this.requireCollection(name);

    if (name != definition.name)
      throw new Error("Collection replacement cannot rename a collection");

    for (const [field, rule] of encryptedFields(previous))
      if (!jsonValuesEqual(rule, definition.fields?.[field]))
        throw new Error(`Changing encrypted field ${field} requires a migration`);
    for (const [field] of encryptedFields(definition))
      if (previous.fields?.[field] && !previous.fields[field].encrypted)
        throw new Error(`Enabling encryption on ${field} requires a migration`);

    this.stageSchema(name, definition);

    for (const [column, rule] of Object.entries(definition.fields ?? {}))
      if (rule.generated === "increment" && previous.fields?.[column]?.generated !== "increment") {
        this.reintroducedSequences.add(`${name}/${column}`);
        this.initializedSequences.delete(`${name}/${column}`);
      }
  }

  public dropCollection(name: string): void {
    this.assertActive();
    this.requireCollection(name);
    this.stageSchema(name, null);
  }

  public async getMetadata(namespace: string): Promise<Uint8Array | null> {
    this.assertActive();

    const key = this.metadataKey(namespace);
    this.observeKey(key);
    this.pendingReads++;

    try {
      const pending = this.writes.get(key);

      const value = pending
        ? pending.type == "delete"
          ? null
          : pending.data
        : await this.reader.get(key);

      this.assertActive();

      return value == null ? null : new Uint8Array(value);
    } finally {
      this.releaseRead();
    }
  }

  public putMetadata(namespace: string, data: Uint8Array): void {
    this.assertActive();
    this.stagePut(this.metadataKey(namespace), data);
  }

  private metadataKey(namespace: string): string {
    if (namespace === "sequences") throw new Error("Sequence metadata is protected");
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(namespace)) throw new Error("Invalid metadata namespace");
    return `__duraxis/metadata/${namespace}`;
  }

  public async *scanCollection(collection: string): AsyncIterable<QueryRow> {
    const context = this.createQueryContext();
    try {
      yield* context.scanCollection(collection);
    } finally {
      context.close();
    }
  }

  public addIndex(collection: string, index: SecondaryIndexDefinition): void {
    this.assertActive();

    const current = this.requireCollection(collection);

    const updated: CollectionDefinition = {
      ...current,
      indexes: [...current.indexes, index],
    };

    this.stageSchema(collection, this.normalizeSchemaInput(updated));
  }

  public removeIndex(collection: string, indexName: string): void {
    this.assertActive();
    const current = this.requireCollection(collection);

    if (!current.indexes.some((index) => index.name == indexName))
      throw new Error(`Unknown index: ${collection}/${indexName}`);

    this.stageSchema(
      collection,
      this.normalizeSchemaInput({
        ...current,
        indexes: current.indexes.filter((index) => index.name != indexName),
      }),
    );
  }

  public async getDocument(
    collection: string,
    id: PrimaryKeyValue,
  ): Promise<DocumentRecord | null> {
    this.assertActive();
    const schema = this.requireCollection(collection);

    id = PrimaryKeyCodec.normalize(primaryType(schema), id);

    const value = await this.get(recordKey(collection, id));

    return value == null
      ? null
      : visibleDocument(schema, this.decodePhysicalDocument(value, schema));
  }

  public static async selectProtected(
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
  ): Promise<QueryPage> {
    if (input.joins?.length) throw new Error("Joined queries do not support pessimistic locking");

    const query = { ...structuredClone({ ...input, lock: undefined }), lock: input.lock };

    const lockOptions = {
      ...runtime.options,
      ...query.lock,
      signal: AbortSignal.any([
        runtime.signal,
        ...(queryOptions.signal ? [queryOptions.signal] : []),
        ...(query.lock?.signal ? [query.lock.signal] : []),
      ]),
    };

    assertLockOptions(lockOptions);

    queryOptions = { ...queryOptions, signal: lockOptions.signal };

    const skipped = new Set<string>();
    const discovery: LogicalQuery = {
      ...query,
      projection: undefined,
      decrypt: undefined,
      limit: undefined,
      lock: undefined,
    };

    let examined = 0;

    const discover = async (source: AsyncIterable<QueryRow>) => {
      let selected = 0;

      const requested =
        query.limit === undefined ? Infinity : query.limit + (page && query.limit > 0 ? 1 : 0);

      if (requested === 0) return;

      const batch: PrimaryKeyValue[] = [];

      const flush = async () => {
        const granted = runtime.acquireBatch
          ? await runtime.acquireBatch(query.collection, batch, lockOptions)
          : await (async () => {
              const granted: PrimaryKeyValue[] = [];
              for (const id of batch)
                try {
                  await runtime.acquire(query.collection, id, lockOptions);
                  granted.push(id);
                } catch (error) {
                  if (!(
                    lockOptions.onLocked === "skip_locked" && error instanceof LockUnavailableError
                  ))
                    throw error;
                }

              return granted;
            })();

        const keys = new Set(granted.map((id) => runtime.resource(query.collection, id)));

        for (const id of batch) {
          const key = runtime.resource(query.collection, id);
          if (!keys.has(key)) skipped.add(key);
        }

        selected += granted.length;

        batch.length = 0;
      };
      for await (const row of source) {
        if (++examined > runtime.limits.maxSelectionCandidates)
          throw new ResourceExhaustedError(
            "selectionCandidates",
            runtime.limits.maxSelectionCandidates,
          );

        if (skipped.has(runtime.resource(query.collection, row.id))) continue;

        batch.push(row.id);

        if (batch.length >= Math.min(32, requested - selected)) await flush();

        if (selected >= requested) break;
      }

      if (batch.length) await flush();
    };

    if (query.limit !== 0) await discover(runtime.discover(discovery, queryOptions));

    await runtime.initialize(lockOptions);
    const active = runtime.active();

    examined = 0;

    if (query.limit !== 0) await discover(active.query(discovery, queryOptions));

    const source: QueryOperator = {
      name: "ProtectedSelection",
      async *execute(context) {
        const planned = active.planCompiler.compile(
          active.planner.plan(query, context.catalog, context.limits),
          context.catalog,
        );
        for await (const row of planned.execute(context))
          if (runtime.owns(query.collection, row.id)) yield row;
      },
    };

    const protectedQuery = { ...query, lock: undefined };

    if (page) return active.queryPage(protectedQuery, source, queryOptions);

    const rows: QueryRow[] = [];
    const memory = materialize<QueryRow>(active.resources, active.limits);

    try {
      for await (const row of active.query(protectedQuery, source, queryOptions)) {
        memory.add(row);
        rows.push(row);
      }

      return { rows, nextCursor: null };
    } finally {
      memory.close();
    }
  }

  public lockRecord(
    collection: string,
    id: PrimaryKeyValue,
    options: LockOptions = {},
  ): Promise<void> {
    this.assertActive();

    assertLockOptions(options);

    if (!this.runtimeHooks.onLock)
      return Promise.reject(new Error("Transaction locking is unavailable in this context"));

    if (options.onLocked === "skip_locked")
      return Promise.reject(new Error("SKIP_LOCKED requires a selection"));

    return this.acquireRecord(collection, id, options);
  }

  private acquireRecord(
    collection: string,
    id: PrimaryKeyValue,
    options: LockOptions,
  ): Promise<void> {
    return this.lockRecords(collection, [id], options).then((ids) => {
      if (!ids.length) throw new LockUnavailableError("Record lock unavailable");
    });
  }

  private lockRecords(
    collection: string,
    ids: readonly PrimaryKeyValue[],
    options: LockOptions = {},
  ): Promise<readonly PrimaryKeyValue[]> {
    this.assertActive();

    assertLockOptions(options);

    if (!Array.isArray(ids) || ids.length > 64) throw new RangeError("Invalid lock batch size");

    if (!this.runtimeHooks.onLock)
      return Promise.reject(new Error("Transaction locking is unavailable"));

    if (!ids.length) return Promise.resolve([]);

    ids = ids.map((id) =>
      PrimaryKeyCodec.normalize(primaryType(this.requireCollection(collection)), id),
    );

    const keys = [...new Set(ids.map((id) => recordKey(collection, id)))].sort();

    if (
      this.lockedRecords.size + keys.filter((key) => !this.lockedRecords.has(key)).length >
      this.limits.maxTransactionLocks
    )
      throw new ResourceExhaustedError("transactionLocks", this.limits.maxTransactionLocks);

    const admission = this.resources.reserve({ queuedOperations: 1 });

    this.pendingLocks++;

    const operation = this.lockQueue.then(async () => {
      this.assertActive();

      try {
        if (
          this.lockedRecords.size + keys.filter((key) => !this.lockedRecords.has(key)).length >
          this.limits.maxTransactionLocks
        )
          throw new ResourceExhaustedError("transactionLocks", this.limits.maxTransactionLocks);

        const acquired = await this.runtimeHooks.onLock!(collection, ids, options);

        if (acquired.identity.ownerId !== this.id)
          throw new Error("Transaction fencing identity mismatch");

        this.ownershipValue = Object.freeze({ ...acquired.identity });

        await this.validateRebase(acquired.snapshot, options.snapshotAdvancement ?? false, keys);

        for (const key of acquired.ids.map((id) => recordKey(collection, id)))
          if (!this.lockedRecords.has(key)) {
            this.resources.reserve({ workingBytes: key.length * 2 + 128 });
            this.lockedRecords.add(key);
          }

        return acquired.ids;
      } catch (error) {
        if (!(options.onLocked === "skip_locked" && error instanceof LockUnavailableError))
          this.abort();

        throw error;
      }
    });

    this.lockQueue = operation.then(
      () => {},
      () => {},
    );

    return operation.finally(() => {
      this.pendingLocks--;
      admission.release();
    });
  }

  private async protectedQuery(
    query: LogicalQuery,
    options: QueryExecutorOptions = {},
    page = false,
  ): Promise<QueryPage> {
    this.assertActive();

    if (!this.runtimeHooks.onLock)
      return Promise.reject(new Error("Record locking requires a transaction context"));

    this.pendingLocks++;

    const result = await Transaction.selectProtected(query, options, page, {
      options: {},
      limits: this.limits,
      signal: this.signal,
      discover: (query, options) => this.query(query, options),
      acquire: (collection, id, lockOptions) => this.acquireRecord(collection, id, lockOptions),
      initialize: async () => {},
      active: () => this,
      resource: recordKey,
      owns: (collection, id) => this.lockedRecords.has(recordKey(collection, id)),
    });

    this.pendingLocks--;

    return result;
  }

  public createQueryContext(accessPolicy?: AccessPolicy, observePredicate = true): QueryContext {
    this.assertActive();

    if (observePredicate) this.predicateObserved = true;

    const catalog = new Map(this.capturedSnapshot.manifest.catalog);

    for (const [name, schema] of this.schemas)
      if (schema == null) catalog.delete(name);
      else catalog.set(name, cloneSchema(schema));

    let context!: QueryContext;

    context = new QueryContext(this.storage, cloneSnapshot(this.capturedSnapshot), this.keys, {
      accessPolicy,
      assertAccess: this.assertAccessScope,
      onPendingCleanup: (promise) => {
        this.pendingCleanup.add(promise);
        this.runtimeHooks.onPendingCleanup?.(promise);

        const complete = () => this.pendingCleanup.delete(promise);

        promise.then(complete, complete);
      },
      onCleanupFailure: this.runtimeHooks.onCleanupFailure,
      resources: this.resources,
      limits: this.limits,
      writes: this.writes,
      catalog,
      onIteratorStart: () => {
        this.pendingReads++;
      },
      onIteratorEnd: () => this.releaseRead(),
      onClose: () => {
        if (accessPolicy === "require-index") {
          this.recordMutationEvent("documentsExamined", context.metrics.recordsExamined);
          this.recordMutationEvent("pendingWritesExamined", context.metrics.pendingWritesExamined);
          this.recordMutationEvent("primaryLookups", context.metrics.primaryLookups);
          this.recordMutationEvent("secondaryIndexLookups", context.metrics.secondaryIndexLookups);
          this.recordMutationEvent("indexEntriesExamined", context.metrics.entriesExamined);
          this.recordMutationEvent("btreeNodesVisited", context.metrics.nodesVisited);
          this.recordMutationEvent("storageReads", context.metrics.storageReads);
        }

        this.queryContexts.delete(context);
      },
    });

    FieldEncryption.forOperation(this)?.bind(context);
    this.queryContexts.add(context);

    return context;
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
    if (query.lock) {
      if (this.isOperator(sourceOrOptions))
        throw new Error("Explicit operators cannot request record locking");

      const transaction = this;

      return (async function* () {
        const result = await transaction.protectedQuery(
          query,
          sourceOrOptions as QueryExecutorOptions | undefined,
        );

        for (const row of result.rows) {
          transaction.assertActive();
          yield row;
        }
      })();
    }

    const context = this.createQueryContext(query.accessPolicy);

    const explicit = this.isOperator(sourceOrOptions) ? sourceOrOptions : undefined;

    const options: QueryExecutorOptions | undefined = explicit
      ? explicitOptions
      : (sourceOrOptions as QueryExecutorOptions | undefined);

    let source: QueryOperator;

    try {
      source =
        explicit ?? this.planCompiler.compile(this.planQuery(query, context), context.catalog);
    } catch (error) {
      context.close();
      throw error;
    }

    const executor = new QueryExecutor(this.queryOptions(options));
    const transaction = this;

    const iterator = (async function* () {
      let unbindSignal = () => {};

      try {
        unbindSignal = transaction.bindSignal(context, options?.signal);
        yield* executor.execute(context, query, source);
      } finally {
        unbindSignal();
        context.close();
        options?.onMetrics?.(Object.freeze({ ...context.metrics }));
      }
    })();

    context.bindCancellation(() => iterator.return(undefined));

    return iterator;
  }

  public async explain(query: LogicalQuery): Promise<ExplainResult> {
    const context = this.createQueryContext(query.accessPolicy, false);

    try {
      const plan = this.planQuery(query, context, true);

      return {
        ...explainPhysicalPlan(plan),
        ...(plan.optimizer ? { planningDurationMs: context.metrics.planningDurationMs } : {}),
      };
    } finally {
      context.close();
    }
  }

  public aggregate(
    query: AggregateQuery,
    options?: QueryExecutorOptions,
  ): AsyncIterable<RelationalRow> {
    if (!query?.relational) throw new Error("Aggregate queries require a relational selection");
    if (query.lock || query.cursor)
      throw new Error("Aggregate queries do not support locking or cursors");

    query = structuredClone(query);

    const context = this.createQueryContext(query.accessPolicy);

    let source: QueryOperator;

    try {
      source = this.planCompiler.compile(this.planQuery(query, context), context.catalog);
    } catch (error) {
      context.close();
      throw error;
    }

    const executor = new QueryExecutor(this.queryOptions(options));
    const transaction = this;

    let finalized = false;

    const finalize = () => {
      if (finalized) return;

      finalized = true;
      context.close();

      options?.onMetrics?.(Object.freeze({ ...context.metrics }));
    };

    const iterator = (async function* () {
      let unbindSignal = () => {};

      try {
        unbindSignal = transaction.bindSignal(context, options?.signal);
        yield* executor.aggregate(context, query, source);
      } finally {
        unbindSignal();
        finalize();
      }
    })();

    context.bindCancellation(() => iterator.return(undefined));

    let finished = false;
    return {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            if (finished) return { done: true as const, value: undefined };

            transaction.assertActive();
            context.assertActive();

            const result = await iterator.next();
            finished = result.done === true;

            return result;
          },
          async return() {
            finished = true;

            try {
              return await iterator.return(undefined);
            } finally {
              finalize();
            }
          },
          async throw(error: unknown) {
            finished = true;

            try {
              return await iterator.throw(error);
            } finally {
              finalize();
            }
          },
        };
      },
    };
  }

  public async aggregateAll(
    query: AggregateQuery,
    options?: QueryExecutorOptions,
  ): Promise<readonly RelationalRow[]> {
    const rows: RelationalRow[] = [];
    const budget = materialize<RelationalRow>(this.resources, this.limits);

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
    if (query.lock) {
      if (this.isOperator(sourceOrOptions))
        throw new Error("Explicit operators cannot request record locking");

      return this.protectedQuery(query, sourceOrOptions as QueryExecutorOptions | undefined, true);
    }

    const context = this.createQueryContext(query.accessPolicy);

    let unbindSignal = () => {};

    try {
      const explicit = this.isOperator(sourceOrOptions) ? sourceOrOptions : undefined;

      const options: QueryExecutorOptions | undefined = explicit
        ? explicitOptions
        : (sourceOrOptions as QueryExecutorOptions | undefined);

      unbindSignal = this.bindSignal(context, options?.signal);

      const source =
        explicit ?? this.planCompiler.compile(this.planQuery(query, context), context.catalog);

      return await new QueryExecutor(this.queryOptions(options)).page(context, query, source);
    } finally {
      unbindSignal();
      context.close();
    }
  }

  private planQuery(query: LogicalQuery, context: QueryContext, diagnostics = false) {
    const plan = this.queryPlanning.plan(query, context, {
      hasPendingWrites: this.writes.size > 0,
      hasSchemaChanges: this.schemas.size > 0,
      protectedSelection: this.concurrency === TransactionConcurrency.PESSIMISTIC_WRITE,
      diagnostics,
    });

    if (!diagnostics) this.runtimeHooks.requestStatistics?.(query.collection);

    return plan;
  }

  private async prepareMutationRelations(options: MutationOptions): Promise<void> {
    const catalog = new Map(this.getCollectionDefinitions().map((schema) => [schema.name, schema]));

    if (![...catalog.values()].some((schema) => schema.foreignKeys?.length)) return;

    this.predicateObserved = true;

    const scope = this.resources.child({});

    try {
      const prepared = new PreparedWrites(scope, this.limits, this.writes, (data) =>
        this.keys.physical.records.logicalBytes(data),
      );

      const manager = new ForeignKeyManager(this.storage, this.keys);

      await manager.prepare(
        this.capturedSnapshot,
        prepared,
        catalog,
        prepared,
        () => this.captureTimestamp(),
        {
          requireIndex: true,
          resources: scope,
          maxCandidates: this.limits.maxSelectionCandidates,
          limits: this.limits,
          signal: options.signal ?? this.signal,
        },
      );

      if (this.concurrency === TransactionConcurrency.PESSIMISTIC_WRITE || options.lock) {
        const records = [...prepared.keys()]
          .map(parseRecordKey)
          .filter((record) => record !== null)
          .sort((a, b) =>
            recordKey(a.collection, a.id).localeCompare(recordKey(b.collection, b.id)),
          );

        for (let offset = 0; offset < records.length;) {
          const collection = records[offset]!.collection;
          const ids: PrimaryKeyValue[] = [];

          while (
            offset < records.length &&
            records[offset]!.collection === collection &&
            ids.length < 32
          ) {
            const record = records[offset++]!;
            if (!this.lockedRecords.has(recordKey(collection, record.id))) ids.push(record.id);
          }

          if (ids.length)
            await this.lockRecords(collection, ids, {
              ...options.lock,
              onLocked:
                options.lock?.onLocked === "skip_locked" ? "nowait" : options.lock?.onLocked,
              signal: options.signal,
            });
        }
      }

      this.stageDocumentBatch(prepared);
    } finally {
      scope.close();
    }
  }

  private recordMutationEvent(metric: keyof MutationMetrics, amount = 1): void {
    this.runtimeHooks.observeMutation?.(metric, amount);
  }

  public explainMutation(
    collection: string,
    predicate: QueryPredicate,
    operation: "update" | "delete" = "update",
    lock?: LockOptions,
  ) {
    const context = this.createQueryContext("require-index", false);

    try {
      return explainMutationPlan(
        this.planner.plan(
          { collection, where: predicate, accessPolicy: "require-index" },
          context.catalog,
          context.limits,
        ),
        operation,
        this.concurrency === TransactionConcurrency.PESSIMISTIC_WRITE || !!lock,
      );
    } finally {
      context.close();
    }
  }

  private mutate(
    collection: string,
    input: BatchInput<RecordSelector | BatchUpdate>,
    update: boolean,
    options: BatchMutationOptions = {},
    many = false,
    deduplicate = false,
  ): Promise<MutationResult> {
    return this.documentOperation(async () => {
      this.indexedMutationValue = true;

      if (this.schemas.size) {
        this.abort();
        throw new IndexRequiredError(collection, "commit schema changes before mutations");
      }

      if (options.mode && options.mode !== "atomic") {
        this.abort();
        throw new Error("Chunked execution requires an independent repository operation");
      }

      if (
        options.batchSize !== undefined &&
        (!Number.isSafeInteger(options.batchSize) ||
          options.batchSize < 1 ||
          options.batchSize > this.limits.maxPendingWrites)
      ) {
        this.abort();
        throw new RangeError("Invalid batchSize");
      }

      try {
        return await executeMutation(
          {
            transaction: this,
            assertActive: () => this.assertActive(),
            observePredicate: () => {
              this.predicateObserved = true;
            },
            observe: (metric, amount) => this.recordMutationEvent(metric, amount),
            lockRecords: (ids, options) => this.lockRecords(collection, ids, options),
            remove: (id) => this.stageDelete(recordKey(collection, id)),
            prepareRelations: (options) => this.prepareMutationRelations(options),
            read: async (id) => {
              const bytes = await this.get(recordKey(collection, id));
              return bytes === null
                ? null
                : this.decodePhysicalDocument(bytes, this.requireCollection(collection));
            },
            write: (id: PrimaryKeyValue, changes: DocumentRecord, previous: DocumentRecord) =>
              this.writeDocument(collection, changes, "update", id, previous),
          },
          collection,
          input,
          update,
          options,
          many,
          deduplicate,
        );
      } catch (error) {
        this.abort();
        throw error;
      }
    });
  }

  public updateOne(
    collection: string,
    predicate: QueryPredicate,
    changes: DocumentRecord,
    options: MutationOptions = {},
  ): Promise<MutationResult> {
    return this.captureDocument(
      changes,
      (changes) => this.mutate(collection, [{ where: predicate, changes }], true, options),
      false,
    );
  }

  public updateMany(
    collection: string,
    predicate: QueryPredicate,
    changes: DocumentRecord,
    options: MutationOptions = {},
  ): Promise<MutationResult> {
    return this.captureDocument(
      changes,
      (changes) => this.mutate(collection, [{ where: predicate, changes }], true, options, true),
      false,
    );
  }

  public deleteOne(
    collection: string,
    predicate: QueryPredicate,
    options: MutationOptions = {},
  ): Promise<MutationResult> {
    return this.mutate(collection, [{ where: predicate }], false, options);
  }

  public deleteMany(
    collection: string,
    predicate: QueryPredicate,
    options: MutationOptions = {},
  ): Promise<MutationResult> {
    return this.mutate(collection, [{ where: predicate }], false, options, true);
  }

  public updateBatch(
    collection: string,
    operations: BatchInput<BatchUpdate>,
    options: BatchMutationOptions = {},
  ): Promise<MutationResult> {
    return this.mutate(collection, operations, true, options);
  }

  public deleteBatch(
    collection: string,
    operations: BatchInput<BatchDelete>,
    options: BatchMutationOptions = {},
  ): Promise<MutationResult> {
    return this.mutate(collection, operations, false, options);
  }

  public updateByIds(
    collection: string,
    ids: BatchInput<PrimaryKeyValue>,
    changes: DocumentRecord,
    options: BatchMutationOptions = {},
  ): Promise<MutationResult> {
    return this.captureDocument(
      changes,
      (changes) =>
        this.mutate(
          collection,
          (async function* () {
            for await (const id of ids) yield { id, changes };
          })(),
          true,
          options,
          false,
          true,
        ),
      false,
    );
  }

  public deleteByIds(
    collection: string,
    ids: BatchInput<PrimaryKeyValue>,
    options: BatchMutationOptions = {},
  ): Promise<MutationResult> {
    return this.mutate(
      collection,
      (async function* () {
        for await (const id of ids) yield { id };
      })(),
      false,
      options,
      false,
      true,
    );
  }

  public insertDocument(collection: string, data: DocumentRecord): Promise<DocumentWriteResult> {
    return this.captureDocument(data, (captured) =>
      this.writeDocument(collection, captured, "insert"),
    );
  }

  public async updateDocument(
    collection: string,
    id: PrimaryKeyValue,
    changes: DocumentRecord,
  ): Promise<DocumentWriteResult> {
    id = PrimaryKeyCodec.normalize(primaryType(this.requireCollection(collection)), id);
    return this.captureDocument(changes, (captured) =>
      this.writeDocument(collection, captured, "update", id),
    );
  }

  public upsertDocument(collection: string, data: DocumentRecord): Promise<DocumentWriteResult> {
    return this.captureDocument(data, async (data) => {
      const schema = this.requireCollection(collection);

      const [primary] = primaryColumn(schema);

      if (!data || typeof data !== "object" || Array.isArray(data))
        throw new TypeError("Document must be an object");

      for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(data)))
        if (!("value" in descriptor)) throw new TypeError("Document accessors are not supported");

      const rawId = Object.hasOwn(data, primary) ? data[primary] : undefined;

      const id =
        rawId === undefined ? undefined : PrimaryKeyCodec.fromStored(primaryType(schema), rawId);

      const previous = id === undefined ? null : await this.get(recordKey(collection, id));

      if (previous) return this.writeDocument(collection, data, "update", id!, undefined, previous);

      return this.writeDocument(collection, data, "insert");
    });
  }

  public async deleteDocument(collection: string, id: PrimaryKeyValue): Promise<void> {
    id = PrimaryKeyCodec.normalize(primaryType(this.requireCollection(collection)), id);

    return this.documentOperation(async () => {
      id = PrimaryKeyCodec.normalize(primaryType(this.requireCollection(collection)), id);
      this.stageDelete(recordKey(collection, id));
    });
  }

  private captureDocument<T>(
    input: DocumentRecord,
    action: (document: DocumentRecord) => Promise<T>,
    queue = true,
  ): Promise<T> {
    let captured: ReturnType<typeof captureDocumentInput> | undefined;

    try {
      this.assertActive();
      captured = captureDocumentInput(input, this.resources, this.limits);

      const document = captured.document;

      const run = async () => {
        try {
          return await action(document);
        } finally {
          captured!.release();
        }
      };

      return (queue ? this.documentOperation(run) : run()).finally(() => captured!.release());
    } catch (error) {
      captured?.release();
      return Promise.reject(error);
    }
  }

  private documentOperation<T>(action: () => Promise<T>): Promise<T> {
    this.assertActive();

    const admission = this.resources.reserve({ queuedOperations: 1 });

    this.pendingReads++;

    const operation = this.documentQueue.then(() => {
      this.assertActive();
      return action();
    });

    this.documentQueue = operation.then(
      () => {},
      () => {},
    );

    return operation.finally(() => {
      admission.release();
      this.releaseRead();
    });
  }

  /** @internal */
  public async [PHYSICAL_IMPORT](
    collection: string,
    id: PrimaryKeyValue,
    document: DocumentRecord,
  ): Promise<void> {
    return this.captureDocument(document, async (input) => {
      const schema = this.requireCollection(collection);

      id = PrimaryKeyCodec.normalize(primaryType(schema), id);

      if (await this.getDocument(collection, id))
        throw new Error("Physical import would replace an existing record");

      const normalized = normalizeOwnedDocument(schema, input, this.limits, true);

      this.stageDocumentBatch(
        new Map([
          [
            recordKey(collection, id),
            { type: "put", data: await this.encodePhysicalDocument(normalized, schema) },
          ],
        ]),
      );
    });
  }

  /** @internal */
  public [PHYSICAL_IMPORT_SEQUENCES](data: Uint8Array): void {
    this.assertActive();
    this.stagePut("__duraxis/metadata/sequences", data);
  }

  /** @internal Re-encode a stored record without applying a logical schema transformation. */
  public async [PHYSICAL_REWRITE](
    collection: string,
    id: PrimaryKeyValue,
    document: DocumentRecord,
  ): Promise<void> {
    return this.transformDocument(collection, id, document, "physical");
  }

  public async [SCHEMA_TRANSFORMATION](
    collection: string,
    id: PrimaryKeyValue,
    document: DocumentRecord,
  ): Promise<void> {
    return this.transformDocument(collection, id, document, "schema");
  }

  /** @internal The exclusive primary scan has already read this record in this transaction. */
  public [ROTATE_FIELD_KEY](
    collection: string,
    id: PrimaryKeyValue,
    document: DocumentRecord,
  ): Promise<void> {
    if (!this.physicalMaintenanceTask)
      throw new Error("Field rotation requires physical maintenance");
    return this.transformDocument(collection, id, document, "rotation");
  }

  private async transformDocument(
    collection: string,
    id: PrimaryKeyValue,
    document: DocumentRecord,
    mode: "physical" | "schema" | "rotation",
  ): Promise<void> {
    this.assertActive();

    id = PrimaryKeyCodec.normalize(primaryType(this.requireCollection(collection)), id);

    return this.captureDocument(document, async (document) => {
      const schema = this.requireCollection(collection);

      id = PrimaryKeyCodec.normalize(primaryType(schema), id);

      if (mode !== "rotation" && !(await this.getDocument(collection, id)))
        throw new Error("Schema transformation requires an existing record");

      const [primary] = primaryColumn(schema);

      if (Object.hasOwn(document, primary))
        throw new Error("Schema transformation cannot change record identity");

      const budget = this.resources.reserve({
        workingBytes:
          estimateBytes(
            document,
            this.limits.maxTransactionWorkingBytes,
            this.limits.maxDocumentDepth,
          ) * 4,
      });

      try {
        if (mode === "schema" && encryptedFields(schema).length)
          throw new Error("Transforming encrypted documents requires a migration");
        const normalized = normalizeOwnedDocument(
          mode === "schema" ? schema : storedSchema(schema),
          document,
          this.limits,
          true,
        );

        this.stageDocumentBatch(
          new Map([
            [
              recordKey(collection, id),
              { type: "put", data: await this.encodePhysicalDocument(normalized, schema) },
            ],
          ]),
        );
      } finally {
        budget.release();
      }
    });
  }

  private async writeDocument(
    collection: string,
    input: DocumentRecord,
    operation: "insert" | "update",
    suppliedId?: PrimaryKeyValue,
    protectedPrevious?: DocumentRecord,
    previousRaw?: Uint8Array,
  ): Promise<DocumentWriteResult> {
    this.assertActive();

    const schema = this.requireCollection(collection);
    const [primary, primaryRule] = primaryColumn(schema);

    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new TypeError("Document must be an object");

    const inputBytes = estimateBytes(
      input,
      this.limits.maxTransactionWorkingBytes,
      this.limits.maxDocumentDepth,
    );

    // captureDocument already accounts for the captured input snapshot. This lease
    // covers the generated/normalized write representation and is resized for prior data.
    const budget = this.resources.reserve({ workingBytes: inputBytes });
    let fieldMemory: FieldMemory | undefined;

    try {
      for (const [name, value] of Object.entries(input))
        if (!fieldDefinition(schema, name) && (value === undefined || types.isDate(value)))
          validateJsonValue(value, this.limits);

      let previous = protectedPrevious;

      if (operation === "update" && !previous) {
        const raw = previousRaw ?? (await this.get(recordKey(collection, suppliedId!)));

        if (raw) {
          budget.resize({
            workingBytes: inputBytes + raw.byteLength * 16 + this.limits.maxDocumentDepth * 128,
          });

          previous = this.decodePhysicalDocument(raw, schema);
        }
      }

      if (operation === "update" && !previous)
        throw new Error(`Record not found: ${collection}/${String(suppliedId)}`);

      const sequenceKey = "__duraxis/metadata/sequences";

      let sequences: Record<string, number> | undefined;
      let sequencesChanged = false;

      const sequence = async (column: string, explicit?: number): Promise<number> => {
        sequences ??= await this.readSequences();

        const key = `${collection}/${column}`;

        let high = sequences[key];

        if (
          high === undefined ||
          (this.sequenceIntroduced(collection, column) && !this.initializedSequences.has(key))
        )
          high = await this.sequenceMaximum(collection, column, high ?? 0);

        const next = explicit === undefined ? high + 1 : Math.max(high, explicit);

        if (!Number.isSafeInteger(next) || next < 1) throw new RangeError("Sequence overflow");

        sequences[key] = next;
        sequencesChanged = true;

        return explicit ?? next;
      };

      const defaultBytes = collectionDefaultWorkingBytes(schema);

      const previousBytes = previous
        ? estimateBytes(
            previous,
            this.limits.maxTransactionWorkingBytes,
            this.limits.maxDocumentDepth,
          )
        : 0;

      const generationBytes = inputBytes + previousBytes * 4 + defaultBytes * 4;

      budget.resize({ workingBytes: generationBytes });

      const encrypted = encryptedFields(schema).length > 0;
      const encryption = encrypted ? FieldEncryption.forOperation(this) : undefined;
      if (encrypted && !encryption) throw new Error("Missing field encryption keys");
      if (encryption) fieldMemory = new FieldMemory(this.resources, this.limits.maxDocumentDepth);
      const stored = previous;
      const logical = encrypted && previous ? storedSchema(schema, input) : schema;
      if (encryption && previous)
        previous = previousValues(
          encryption,
          fieldMemory!,
          this.keys.namespace,
          schema,
          recordKey(collection, suppliedId!),
          previous,
          input,
        );
      const rules = { ...logical.fields, [primary]: primaryRule };

      const previousWithId = previous
        ? {
            ...previous,
            [primary]: suppliedId instanceof Date ? suppliedId.toISOString() : suppliedId,
          }
        : undefined;

      if (previous) validateJsonValue(previous, this.limits);

      const document = await generateOwnedDocumentValues(
        rules,
        input,
        { operation, now: this.captureTimestamp(), sequence, limits: this.limits },
        previousWithId,
      );

      const rawId = document[primary];
      const id = PrimaryKeyCodec.fromStored(primaryType(schema), rawId);

      if (operation === "insert" && (await this.getDocument(collection, id)))
        throw new Error(`Record already exists: ${collection}/${String(id)}`);

      if (
        operation === "update" &&
        PrimaryKeyCodec.compare(primaryType(schema), id, suppliedId) !== 0
      )
        throw new Error("Primary key cannot be modified");

      delete document[primary];

      const normalized = normalizeOwnedDocument(logical, document, this.limits, true);
      const key = recordKey(collection, id);
      const persisted = encryption
        ? encryptDocument(
            encryption,
            fieldMemory!,
            this.keys.namespace,
            schema,
            key,
            normalized,
            this.limits.maxDocumentBytes,
            previous,
            stored,
          )
        : normalized;
      const encoding = measureDocumentEncoding(persisted, this.limits);

      budget.resize({ workingBytes: Math.max(generationBytes, encoding.bytes) });

      const result = {
        id,
        document: protectedPrevious ? persisted : visibleDocument(schema, persisted),
      };
      if (stored && jsonValuesEqual(persisted, stored)) return result;

      for (const index of schema.indexes)
        for (const part of index.fields ??
          (index.field ? [{ field: index.field, order: "ASC" as const }] : []))
          indexedValue(normalized, part.field, fieldDefinition(schema, part.field), id);

      const pending = new Map<string, PendingWrite>([
        [
          key,
          {
            type: "put",
            data: await this.encodePhysicalDocument(persisted, schema, encoding, true),
          },
        ],
      ]);

      if (sequencesChanged)
        pending.set(sequenceKey, {
          type: "put",
          data: this.keys.physical.metadata.encodeSequences(sequences!),
        });

      this.stageDocumentBatch(pending);

      if (sequencesChanged)
        for (const column of Object.keys(rules))
          if (rules[column]!.generated === "increment")
            this.initializedSequences.add(`${collection}/${column}`);

      return result;
    } finally {
      fieldMemory?.release();
      budget.release();
    }
  }

  private sequenceIntroduced(collection: string, column: string): boolean {
    return (
      this.reintroducedSequences.has(`${collection}/${column}`) ||
      (this.schemas.has(collection) &&
        this.capturedSnapshot.manifest.catalog.get(collection)?.fields?.[column]?.generated !==
          "increment")
    );
  }

  private async readSequences(): Promise<Record<string, number>> {
    const key = "__duraxis/metadata/sequences";

    const staged = this.writes.get(key);

    const raw = staged?.type === "put" ? staged.data : await this.reader.get(key);

    if (raw && raw.byteLength > this.limits.maxDocumentBytes)
      throw new ResourceExhaustedError("documentBytes", this.limits.maxDocumentBytes);

    const sequences: unknown = raw ? this.keys.physical.metadata.decodeSequences(raw) : {};

    if (
      !sequences ||
      typeof sequences !== "object" ||
      Array.isArray(sequences) ||
      Object.entries(sequences).some(
        ([key, value]) =>
          !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}\/[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(key) ||
          typeof value !== "number" ||
          !Number.isSafeInteger(value) ||
          value < 0,
      )
    )
      throw new Error("Corrupt sequence metadata");

    return sequences as Record<string, number>;
  }

  private async sequenceMaximum(collection: string, column: string, high: number): Promise<number> {
    if (this.requiresIndexedMutations)
      throw new IndexRequiredError(
        collection,
        "initialize sequence metadata before indexed mutations",
      );

    const [primary] = primaryColumn(this.requireCollection(collection));

    for await (const row of this.scanCollection(collection)) {
      const value = column === primary ? row.id : row.document[column];

      if (
        value !== undefined &&
        (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
      )
        throw new Error("Cannot initialize sequence from invalid values");

      if (typeof value === "number") high = Math.max(high, value);
    }

    return high;
  }

  public async prepareSequencesForCommit(): Promise<void> {
    this.assertActive();

    if (this.pendingReads !== 0)
      throw new TransactionStateError(
        "Transaction has pending document operations; await all writes",
      );

    const columns: Array<{ collection: string; column: string; key: string }> = [];

    for (const [collection, schema] of this.schemas)
      for (const [column, rule] of Object.entries(schema?.fields ?? {})) {
        const key = `${collection}/${column}`;

        if (
          rule.generated === "increment" &&
          this.sequenceIntroduced(collection, column) &&
          !this.initializedSequences.has(key)
        )
          columns.push({ collection, column, key });
      }

    if (!columns.length) return;

    await this.documentOperation(async () => {
      const sequences = await this.readSequences();

      const memory = this.resources.reserve({
        workingBytes: estimateBytes(
          sequences,
          this.limits.maxTransactionWorkingBytes,
          this.limits.maxDocumentDepth + 2,
        ),
      });

      try {
        for (const { collection, column, key } of columns)
          sequences[key] = await this.sequenceMaximum(collection, column, sequences[key] ?? 0);

        this.stageDocumentBatch(
          new Map([
            [
              "__duraxis/metadata/sequences",
              { type: "put", data: this.keys.physical.metadata.encodeSequences(sequences) },
            ],
          ]),
        );

        for (const { key } of columns) this.initializedSequences.add(key);
      } finally {
        memory.release();
      }
    });
  }

  public captureTimestamp(): Date {
    const now = this.runtimeHooks.clock?.() ?? new Date();

    if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
      throw new TypeError("Invalid operation timestamp");

    return new Date(now.getTime());
  }

  private stageDocumentBatch(pending: ReadonlyMap<string, PendingWrite>): void {
    const stagedReservations = new Map<string, ResourceReservation>(),
      transitionReservations: ResourceReservation[] = [],
      finalAmounts = new Map<
        string,
        { writes: number; writeBytes: number; workingBytes: number }
      >(),
      undo: Array<() => void> = [];

    try {
      for (const [key, operation] of pending) {
        const isPut = operation.type === "put",
          data = isPut ? operation.data : undefined,
          bytes = isPut ? operation.data.byteLength : 0,
          logicalBytes = isPut ? this.keys.physical.records.logicalBytes(operation.data) : 0;
        if (logicalBytes > this.limits.maxDocumentBytes)
          throw new ResourceExhaustedError("documentBytes", this.limits.maxDocumentBytes);
        const retained = isPut
            ? (this.keys.physical.records.retainedBytes?.(operation.data) ?? bytes)
            : 0,
          reservation = isPut
            ? this.keys.physical.records.takePreparedReservation?.(operation.data)
            : undefined,
          previous = this.writeReservations.get(key),
          previousWrite = this.writes.get(key),
          previousBytes = previousWrite?.type === "put" ? previousWrite.data.byteLength : 0,
          retainedAmount = Math.max(bytes, retained) + key.length * 2 + 128,
          targetAmounts = { writes: 1, writeBytes: bytes, workingBytes: retainedAmount },
          amounts = previous ? { workingBytes: retainedAmount } : targetAmounts;
        let next: ResourceReservation;
        try {
          next = reservation
            ? reservation.transfer(this.resources, amounts)
            : this.resources.reserve(amounts);
        } catch (error) {
          if (reservation && data) this.keys.physical.records.discardPrepared?.(data, reservation);
          throw error;
        }
        try {
          if (previous && previous !== next && bytes > previousBytes)
            transitionReservations.push(
              this.resources.reserve({ writeBytes: bytes - previousBytes }),
            );
        } catch (error) {
          if (reservation && data) this.keys.physical.records.discardPrepared?.(data, next);
          else next.release();
          throw error;
        }
        stagedReservations.set(key, next);
        finalAmounts.set(key, targetAmounts);
        undo.push(() => {
          if (reservation && data) this.keys.physical.records.discardPrepared?.(data, next);
          else next.release();
        });
      }

      this.assertActive();
    } catch (cause) {
      for (const reservation of transitionReservations) reservation.release();
      for (const restore of undo.reverse()) restore();
      throw cause;
    }

    // All positive deltas are admitted while the previous writes and leases are
    // still intact. No asynchronous work occurs while those credits transfer.
    for (const reservation of transitionReservations) reservation.release();

    for (const [key, operation] of pending) {
      const previous = this.writeReservations.get(key),
        next = stagedReservations.get(key)!;
      if (previous && previous !== next) {
        previous.release();
        next.resize(finalAmounts.get(key)!);
      }
      this.writes.set(key, operation);
      this.writeReservations.set(key, next);
      const timing =
        operation.type === "put" ? this.encodedWriteTimings.get(operation.data) : undefined;
      if (timing && operation.type === "put")
        this.physicalWriteObservations.set(key, {
          collection: timing.collection,
          bytes: operation.data.byteLength,
          codecMs: timing.codecMs,
        });
      else this.physicalWriteObservations.delete(key);
    }
  }

  /** @internal Final, staged application writes only; the database reads this after commit. */
  public committedPhysicalWriteObservations() {
    return [...this.physicalWriteObservations.values()];
  }

  private observeKey(key: string): void {
    if (this.observedKeys.has(key)) return;
    this.resources.reserve({ workingBytes: key.length * 2 + 96 });
    this.observedKeys.add(key);
  }

  public get dataGeneration(): string {
    return this.capturedSnapshot.manifest.transactionId;
  }

  public async validateRebase(
    snapshot: Snapshot,
    advance = true,
    additionalKey?: string | readonly string[],
  ): Promise<void> {
    this.assertActive();
    if (snapshot.storageVersion === this.capturedSnapshot.storageVersion) return;

    if (snapshot.manifest.transactionId === this.capturedSnapshot.manifest.transactionId) {
      const before = this.capturedSnapshot.manifest,
        after = snapshot.manifest;

      if (
        before.primaryRoot !== after.primaryRoot ||
        before.commitHead !== after.commitHead ||
        JSON.stringify([...before.indexRoots]) !== JSON.stringify([...after.indexRoots]) ||
        !mapsEqual(before.physicalLayouts, after.physicalLayouts) ||
        !mapsEqual(before.physicalLineages, after.physicalLineages) ||
        !mapsEqual(before.physicalMaintenance, after.physicalMaintenance) ||
        before.physicalCodecIdentity !== after.physicalCodecIdentity ||
        !catalogsEqual(before.catalog, after.catalog)
      )
        throw new Error("Data generation reused with inconsistent snapshot");

      this.capturedSnapshot = cloneSnapshot(snapshot);
      this.reader = new ManifestSnapshotReader(
        this.storage,
        this.capturedSnapshot,
        this.keys,
        this.limits,
      );

      return;
    }
    this.recordConcurrencyEvent("rebaseAttempts");

    const beforeCatalog = this.capturedSnapshot.manifest.catalog;
    const afterCatalog = snapshot.manifest.catalog;

    const catalogChanged = !catalogsEqual(beforeCatalog, afterCatalog);

    const dependentCatalogChanged =
      [...this.observedCollections].some(
        (name) =>
          this.capturedSnapshot.manifest.physicalLineages?.get(name) !==
          snapshot.manifest.physicalLineages?.get(name),
      ) ||
      (catalogChanged &&
        (this.schemas.size > 0 ||
          this.catalogObserved ||
          [...beforeCatalog.values(), ...afterCatalog.values()].some(
            (schema) => schema.foreignKeys?.length,
          ) ||
          [...this.observedCollections].some(
            (name) =>
              collectionSchemaSignature(beforeCatalog.get(name)) !==
              collectionSchemaSignature(afterCatalog.get(name)),
          )));

    const schemaDependsOnRecords =
      this.schemas.size > 0 &&
      [...this.writes.keys(), ...this.observedKeys].some((key) => parseRecordKey(key) !== null);

    if (
      this.pendingReads ||
      this.predicateObserved ||
      schemaDependsOnRecords ||
      this.queryContexts.size ||
      dependentCatalogChanged
    ) {
      if (this.predicateObserved) this.recordConcurrencyEvent("predicateConflicts");

      this.recordConcurrencyEvent("rejectedSnapshotAdvancements");

      throw new TransactionConflictError();
    }

    const primary = new PrimaryIndex(this.storage, this.keys);

    const keys = new Set([
      ...this.observedKeys,
      ...this.writes.keys(),
      ...(!advance && additionalKey
        ? typeof additionalKey === "string"
          ? [additionalKey]
          : additionalKey
        : []),
    ]);

    const memory = this.resources.reserve({
      workingBytes: [...keys].reduce((n, key) => n + key.length * 2 + 64, 0),
    });

    try {
      for (const key of keys) {
        const expected = await primary.getReference(this.capturedSnapshot.manifest, key);
        const actual = await primary.getReference(snapshot.manifest, key);

        if (expected !== actual || (expected === null && this.observedKeys.has(key))) {
          this.recordConcurrencyEvent("recordConflicts");
          this.recordConcurrencyEvent("rejectedSnapshotAdvancements");

          throw new TransactionConflictError();
        }

        this.assertActive();
      }

      this.recordConcurrencyEvent("successfulRebases");

      if (advance) {
        this.recordConcurrencyEvent("snapshotAdvancements");
        this.capturedSnapshot = cloneSnapshot(snapshot);
        this.reader = new ManifestSnapshotReader(
          this.storage,
          this.capturedSnapshot,
          this.keys,
          this.limits,
        );
      }
    } finally {
      memory.release();
    }
  }

  public recordConcurrencyEvent(metric: keyof ConcurrencyMetrics, amount = 1): void {
    this.runtimeHooks.observeConcurrency?.(metric, amount);
  }

  public async drainLocks(): Promise<void> {
    await this.lockQueue;
  }

  public prepareForCommit(): PreparedTransaction {
    this.assertActive();

    if (this.pendingReads != 0 || this.pendingLocks != 0)
      throw new TransactionStateError("Transaction has pending reads; await all tx.get() calls");

    const preparationBytes = [...this.writes].reduce(
      (n, [key, op]) =>
        n +
        key.length * 2 +
        96 +
        (op.type == "put"
          ? (this.keys.physical.records.retainedBytes?.(op.data) ?? op.data.byteLength)
          : 0),
      0,
    );

    if (this.preparationReservation)
      this.preparationReservation.resize({ workingBytes: preparationBytes });
    else this.preparationReservation = this.resources.reserve({ workingBytes: preparationBytes });

    this.stateValue = "PREPARING";

    const writes = new Map<string, PendingWrite>();

    for (const [key, operation] of this.writes)
      writes.set(
        key,
        operation.type == "delete"
          ? { type: "delete" }
          : {
              type: "put",
              data: this.keys.physical.records.copyBytes(operation.data),
            },
      );

    return {
      physicalReorganization: this.physicalReorganization,
      physicalRecordPolicies: new Map(this.physicalRecordPolicies),
      recreatedCollections: new Set(this.recreatedCollections),
      snapshot: cloneSnapshot(this.capturedSnapshot),
      writes,
      schemaChanges: new Map(
        [...this.schemas].map(([name, schema]) => [
          name,
          schema == null ? null : cloneSchema(schema),
        ]),
      ),
    };
  }

  public async waitForReads(): Promise<void> {
    if (this.pendingReads == 0) return;

    await new Promise<void>((resolve) => {
      this.readWaiters.push(resolve);
    });
  }

  public beginPublication(): void {
    this.assertAccessScope?.();

    if (this.stateValue != "PREPARING")
      throw new TransactionStateError("Transaction is not preparing");

    this.onPublication?.();
    this.stateValue = "COMMITTING";
  }

  public markCommitted(): void {
    if (this.stateValue != "PREPARING" && this.stateValue != "COMMITTING")
      throw new TransactionStateError("Invalid transaction state");

    this.stateValue = "COMMITTED";
  }

  public markUnknown(): void {
    this.stateValue = "UNKNOWN";
  }

  public abort(): void {
    if (this.stateValue == "COMMITTING") return;
    if (this.stateValue != "COMMITTED" && this.stateValue != "UNKNOWN") this.stateValue = "ABORTED";
  }

  public rejectPublication(retry = false): void {
    if (this.stateValue != "COMMITTING")
      throw new TransactionStateError("No publication in progress");

    this.stateValue = retry ? "ACTIVE" : "ABORTED";
    this.runtimeHooks.onPublicationRejected?.();
  }

  public close(): void {
    if (this.stateValue == "COMMITTING") return;

    this.localCancellation.abort(new TransactionStateError("Transaction is closed"));

    if (this.stateValue == "ACTIVE" || this.stateValue == "PREPARING") this.abort();

    for (const context of [...this.queryContexts])
      context.cancel(new TransactionStateError("Transaction is closed"));

    this.queryContexts.clear();
    this.lockedRecords.clear();
    this.immutableCache.dispose();
    this.writes.clear();
    this.schemas.clear();
    this.writeReservations.clear();
    this.schemaReservations.clear();

    if (this.pendingCleanup.size)
      void Promise.allSettled([...this.pendingCleanup]).then(() => this.resources.close());
    else this.resources.close();

    this.snapshotValue = undefined;
    this.readerValue = undefined;
  }

  public createMaterializationBudget<T>() {
    return materialize<T>(this.resources, this.limits);
  }

  private decodePhysicalDocument(bytes: Uint8Array, schema: CollectionDefinition): DocumentRecord {
    return this.keys.physical.records.decode(
      bytes,
      this.limits.maxDocumentBytes,
      {
        schema,
        limits: {
          logicalDocumentBytes: this.limits.maxDocumentBytes,
          persistedBytes: this.limits.maxStorageReadBytes,
          structuralBytes: this.limits.maxDocumentBytes * 16 + this.limits.maxDocumentDepth * 128,
          structuralDepth: this.limits.maxDocumentDepth,
        },
      },
      this.resources,
    );
  }

  private async encodePhysicalDocument(
    document: DocumentRecord,
    schema: CollectionDefinition,
    encoding?: ReturnType<typeof measureDocumentEncoding>,
    observeCommittedWrite = false,
  ): Promise<Uint8Array> {
    const records = this.keys.physical.records;
    const started = performance.now();
    const bytes = await records.prepareDocument(
      document,
      schema,
      this.recreatedCollections.has(schema.name)
        ? undefined
        : this.capturedSnapshot.manifest.physicalLayouts?.get(schema.name),
      this.limits,
      this.resources,
      this.signal,
      this.physicalRecordPolicies.get(schema.name),
      encoding,
      true,
    );
    if (observeCommittedWrite)
      this.encodedWriteTimings.set(bytes, {
        collection: schema.name,
        codecMs: performance.now() - started,
      });
    return bytes;
  }

  private reserveWrite(key: string, bytes: number, logicalBytes = bytes): void {
    if (logicalBytes > this.limits.maxDocumentBytes)
      throw new ResourceExhaustedError("documentBytes", this.limits.maxDocumentBytes);

    const amounts = { writes: 1, writeBytes: bytes, workingBytes: bytes + key.length * 2 + 128 };
    const current = this.writeReservations.get(key);

    if (current) current.resize(amounts);
    else this.writeReservations.set(key, this.resources.reserve(amounts));
  }

  private stageDelete(key: string): void {
    this.reserveWrite(key, 0);
    this.writes.set(key, { type: "delete" });
  }

  private normalizeSchemaInput(definition: CollectionDefinition): CollectionDefinition {
    const size = estimateBytes(
      definition,
      this.limits.maxTransactionWorkingBytes,
      this.limits.maxDocumentDepth + 4,
    );

    const memory = this.resources.reserve({ workingBytes: size * 4 });

    try {
      const schema = normalizeCollection(definition, this.limits);
      requireFieldKeys(schema, FieldEncryption.forOperation(this));
      return schema;
    } finally {
      memory.release();
    }
  }

  private stageSchema(name: string, schema: CollectionDefinition | null): void {
    if (this.requiresIndexedMutations) {
      this.abort();

      throw new IndexRequiredError(
        name,
        "schema changes must use a separate transaction from mutations",
      );
    }

    const amounts = {
      workingBytes:
        estimateBytes(
          schema,
          this.limits.maxTransactionWorkingBytes,
          this.limits.maxDocumentDepth + 4,
        ) + 128,
    };

    const current = this.schemaReservations.get(name);

    if (current) current.resize(amounts);
    else this.schemaReservations.set(name, this.resources.reserve(amounts));

    if (schema === null) this.recreatedCollections.add(name);
    this.schemas.set(name, schema);
  }

  private stagePut(key: string, data: Uint8Array): void {
    if (!(data instanceof Uint8Array)) throw new TypeError("Storage value must be Uint8Array");
    const logicalBytes = this.keys.physical.records.logicalBytes(data);
    if (logicalBytes > this.limits.maxDocumentBytes)
      throw new ResourceExhaustedError("documentBytes", this.limits.maxDocumentBytes);

    const current = this.writeReservations.get(key),
      target = {
        writes: 1,
        writeBytes: data.byteLength,
        workingBytes: data.byteLength + key.length * 2 + 128,
      },
      temporary = current
        ? this.resources.reserve({ workingBytes: data.byteLength + key.length * 2 + 128 })
        : undefined,
      next = current ?? this.resources.reserve(target);
    try {
      const copied = this.keys.physical.records.copyBytes(data);
      if (current) next.resize(target);
      this.writes.set(key, { type: "put", data: copied });
      this.writeReservations.set(key, next);
    } catch (error) {
      if (!current) next.release();
      throw error;
    } finally {
      temporary?.release();
    }
  }

  private releaseRead(): void {
    if (this.pendingReads > 0) this.pendingReads--;
    if (this.pendingReads == 0) for (const resolve of this.readWaiters.splice(0)) resolve();
  }

  private queryOptions(options?: QueryExecutorOptions): QueryExecutorOptions {
    return {
      ...options,
      cursorEncryption: this.runtimeHooks.cursorEncryption ?? this.cursorKeyring,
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

  private collection(name: string): CollectionDefinition | undefined {
    return this.schemas.has(name)
      ? (this.schemas.get(name) ?? undefined)
      : this.capturedSnapshot.manifest.catalog.get(name);
  }

  private requireCollection(name: string): CollectionDefinition {
    this.observedCollections.add(name);
    const schema = this.collection(name);

    if (!schema) throw new Error(`Unknown collection: ${name}`);

    return schema;
  }

  private assertActive(): void {
    this.operationSignal?.throwIfAborted();

    if (this.stateValue != "ACTIVE")
      throw new TransactionStateError("Transaction is no longer active");

    this.assertAccessScope?.();
  }

  private validateKey(key: string): void {
    if (Buffer.byteLength(key) > 1024) throw new ResourceExhaustedError("keyBytes", 1024);
    this.keys.validateLogicalKey(key);
    encodeIndexKey(new TextEncoder().encode(key));
  }
}
