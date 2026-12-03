import { evaluatePredicate } from "../executor/predicate.js";
import type { QueryPredicate } from "../model/query.js";
import { collectionSchemaSignature } from "../../catalog/collection-schema.js";
import { IndexRequiredError, hasLogicalRange } from "../planner/access-policy.js";
import type { AccessPolicy, LogicalIndexRange } from "../model/query.js";
import {
  PrimaryKeyCodec,
  primaryIdentity,
  type PrimaryKeyValue,
} from "../../generation/primary-key.js";
import {
  ResourceScope,
  OperationCancelledError,
  ResourceExhaustedError,
  resourceLimits,
  estimateBytes,
  type ResourceLimits,
  type ResourceReservation,
} from "../../resources/resource-manager.js";
import type { StorageDriver } from "@duraxis/storage";
import type { Snapshot } from "../../commit/manifest.js";
import {
  RECORD_PREFIX,
  decodeDocument,
  indexFields,
  fieldDefinition,
  primaryType,
  indexedValue,
  parseRecordKey,
  recordKey,
  type CollectionDefinition,
  type DocumentRecord,
  type IndexScalar,
} from "../../catalog/collection-schema.js";
import type { PendingWrite } from "../../transactions/transaction.js";
import { StorageKeyManager } from "../../security/storage-key-manager.js";
import { PrimaryIndex } from "../../indexes/primary/primary-index.js";
import { BPlusTreeNodeStore } from "../../indexes/bptree/bptree-node-store.js";
import { BPlusTreeNodeCache } from "../../indexes/bptree/bptree-node-cache.js";
import {
  SecondaryIndexManager,
  secondaryIndexBounds,
  type SecondaryIndexScanOptions,
} from "../../indexes/secondary/secondary-index-manager.js";
import {
  decodeSecondaryKey,
  compareBytes,
  encodeSecondaryKey,
  prefixSuccessor,
} from "../../indexes/index-key.js";
import type { QueryRow } from "../executor/predicate.js";

export interface QueryMetrics {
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

function cloneWrites(
  source: ReadonlyMap<string, PendingWrite> | undefined,
): Map<string, PendingWrite> {
  const result = new Map<string, PendingWrite>();
  for (const [key, write] of source ?? [])
    result.set(
      key,
      write.type == "delete"
        ? { type: "delete" }
        : { type: "put", data: new Uint8Array(write.data) },
    );
  return result;
}

export class QueryContext {
  public readonly resources: ResourceScope;
  public readonly limits: Readonly<ResourceLimits>;
  private readonly iteratorReservations: ResourceReservation[] = [];
  private readonly primary: PrimaryIndex;
  private readonly secondary: SecondaryIndexManager;
  private readonly nodeCache: BPlusTreeNodeCache;
  private readonly writes: Map<string, PendingWrite>;
  private readonly pendingCollections = new Map<
    string,
    Map<string, { id: PrimaryKeyValue; write: PendingWrite }>
  >();
  private readonly controller = new AbortController();
  private readonly startedAt = performance.now();
  private active = true;
  private iterators = 0;
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly cancellationReturns = new Set<() => Promise<unknown>>();

  public readonly metrics: QueryMetrics = {
    aggregateInputRows: 0,
    aggregateOutputRows: 0,
    groupsCreated: 0,
    indexOnlyExecutions: 0,
    storageBytes: 0,
    documentsRetrieved: 0,
    peakWorkingBytes: 0,
    lateMaterializationFetches: 0,
    pendingWritesExamined: 0,
    primaryLookups: 0,
    secondaryIndexLookups: 0,
    storageReads: 0,
    storageWrites: 0,
    nodesVisited: 0,
    entriesExamined: 0,
    recordsExamined: 0,
    recordsReturned: 0,
    cacheHits: 0,
    cacheMisses: 0,
    durationMs: 0,
  };
  private snapshotValue?: Snapshot;

  public get snapshot(): Snapshot {
    this.assertActive();
    return this.snapshotValue!;
  }

  private readonly catalogValue = new Map<string, CollectionDefinition>();
  public get catalog(): ReadonlyMap<string, CollectionDefinition> {
    return this.catalogValue;
  }

  public constructor(
    storage: StorageDriver,
    snapshot: Snapshot,
    keys: StorageKeyManager,
    private readonly options: QueryContextOptions = {},
  ) {
    this.snapshotValue = snapshot;

    this.limits = options.limits ?? resourceLimits();
    if (options.accessPolicy === "require-index")
      for (const metric of [
        "entriesExamined",
        "recordsExamined",
        "pendingWritesExamined",
      ] as const) {
        let count = 0;
        Object.defineProperty(this.metrics, metric, {
          enumerable: true,
          get: () => count,
          set: (value: number) => {
            if (value > this.limits.maxSelectionCandidates)
              throw new ResourceExhaustedError(metric, this.limits.maxSelectionCandidates);
            count = value;
          },
        });
      }

    this.resources = (options.resources ?? new ResourceScope({})).child({
      workingBytes: this.limits.maxQueryWorkingBytes,
      spillBytes: this.limits.maxSpillBytes,
    });

    try {
      this.resources.reserve({
        queries: 1,
        iterators: 1,
        workingBytes: estimateBytes(
          [...(options.writes ?? [])],
          this.limits.maxQueryWorkingBytes,
          this.limits.maxDocumentDepth + 4,
        ),
      });
    } catch (error) {
      this.resources.close();
      throw error;
    }

    const queryStorage: StorageDriver = {
      put: storage.put.bind(storage),
      delete: storage.delete.bind(storage),
      list: storage.list.bind(storage),
      get: async (key, options) => {
        this.metrics.storageReads++;

        const result = await storage.get(key, {
          ...options,
          signal: options?.signal ? AbortSignal.any([this.signal, options.signal]) : this.signal,
        });

        this.metrics.storageBytes += result?.data.byteLength ?? 0;

        return result;
      },
    };

    this.nodeCache = new BPlusTreeNodeCache(
      new BPlusTreeNodeStore(queryStorage, keys),
      256,
      Math.min(4 * 1024 * 1024, this.limits.maxQueryWorkingBytes),
      this.resources,
    );

    this.primary = new PrimaryIndex(queryStorage, keys, this.nodeCache);
    this.secondary = new SecondaryIndexManager(queryStorage, keys, this.nodeCache);
    this.writes = cloneWrites(options.writes);

    for (const [name, definition] of options.catalog ?? snapshot.manifest.catalog)
      this.catalogValue.set(name, definition);

    this.timer = setTimeout(
      () => this.cancel(new OperationCancelledError("Query lifetime expired")),
      this.limits.maxQueryDurationMs,
    );

    this.timer.unref();
  }

  public get generation(): string {
    return this.snapshot.manifest.transactionId || "initial";
  }
  public get signal(): AbortSignal {
    return this.controller.signal;
  }
  public get isActive(): boolean {
    return this.active;
  }

  public bindCancellation(close: () => Promise<unknown>): () => void {
    this.cancellationReturns.add(close);
    return () => this.cancellationReturns.delete(close);
  }

  private managed(factory: () => AsyncIterable<QueryRow>): AsyncIterable<QueryRow> {
    const context = this;

    const iterator = (async function* () {
      const unbind = context.bindCancellation(() => iterator.return(undefined));
      try {
        yield* factory();
      } finally {
        unbind();
      }
    })();
    return iterator;
  }

  public scanCollection(
    collection: string,
    options: {
      readonly direction?: "ASC" | "DESC";
      readonly limit?: number;
      readonly signal?: AbortSignal;
    } = {},
  ): AsyncIterable<QueryRow> {
    if (this.options.accessPolicy === "require-index")
      throw new IndexRequiredError(collection, "collection scan forbidden");
    return this.managed(() => this.scanCollectionRows(collection, options));
  }

  public normalizeId(collection: string, id: PrimaryKeyValue): PrimaryKeyValue {
    return PrimaryKeyCodec.normalize(primaryType(this.schema(collection)), id);
  }

  public scanPrimaryRange(collection: string, range: LogicalIndexRange): AsyncIterable<QueryRow> {
    if (!hasLogicalRange(range))
      throw new IndexRequiredError(collection, "unrestricted primary range");
    return this.managed(() => this.scanCollectionRows(collection, {}, range));
  }

  public scanIndex(
    collection: string,
    index: string,
    options: SecondaryIndexScanOptions = {},
  ): AsyncIterable<QueryRow> {
    this.metrics.secondaryIndexLookups++;
    return this.managed(() => this.scanIndexRows(collection, index, options));
  }

  public scanPrimaryKeys(
    collection: string,
    range?: LogicalIndexRange,
    direction: "ASC" | "DESC" = "ASC",
  ): AsyncIterable<QueryRow> {
    this.metrics.indexOnlyExecutions++;
    return this.managed(() => this.scanCollectionRows(collection, { direction }, range, true));
  }

  public scanIndexOnly(
    collection: string,
    index: string,
    options: SecondaryIndexScanOptions = {},
  ): AsyncIterable<QueryRow> {
    this.metrics.secondaryIndexLookups++;
    return this.managed(() => this.scanIndexRows(collection, index, options, true));
  }

  public close(
    reason: unknown = new Error("Query context is closed"),
    cleanup?: () => Promise<unknown>,
  ): void {
    if (!this.active) return;

    this.active = false;
    clearTimeout(this.timer);
    this.cancellationReturns.clear();

    const cache = this.nodeCache.getMetrics();

    this.metrics.cacheHits = cache.hits;
    this.metrics.cacheMisses = cache.misses;
    this.metrics.durationMs = performance.now() - this.startedAt;
    this.metrics.peakWorkingBytes = this.resources.metrics().highWater.workingBytes ?? 0;

    this.controller.abort(reason);
    this.nodeCache.clear();
    this.writes.clear();
    this.pendingCollections.clear();
    this.catalogValue.clear();

    this.snapshotValue = undefined;

    while (this.iterators > 0) this.end();

    const finish = () => {
      this.resources.close();
      this.options.onClose?.();
    };

    if (cleanup) {
      const pending = Promise.resolve().then(cleanup);

      this.options.onPendingCleanup?.(pending);

      pending.then(finish, (error) => {
        this.options.onCleanupFailure?.(error);
        finish();
      });
    } else finish();
  }

  public cancel(reason: unknown = new Error("Query cancelled")): void {
    const callbacks = [...this.cancellationReturns];
    this.cancellationReturns.clear();
    this.close(
      reason,
      callbacks.length
        ? async () => {
            const results = await Promise.allSettled(
              callbacks.map((callback) => Promise.resolve().then(callback)),
            );

            const errors = results
              .filter((result) => result.status == "rejected")
              .map((result) => result.reason);

            if (errors.length) throw new AggregateError(errors, "Query iterator cleanup failed");
          }
        : undefined,
    );
  }

  public assertActive(): void {
    if (!this.active) throw this.controller.signal.reason ?? new Error("Query context is closed");
    this.options.assertAccess?.();
  }

  private begin(): void {
    this.assertActive();
    this.iteratorReservations.push(this.resources.reserve({ iterators: this.iterators ? 1 : 0 }));
    this.iterators++;
    this.options.onIteratorStart?.();
  }

  private end(): void {
    if (this.iterators == 0) return;
    this.iterators--;
    this.iteratorReservations.pop()?.release();
    this.options.onIteratorEnd?.();
  }

  private schema(collection: string): CollectionDefinition {
    const schema = this.catalog.get(collection);
    if (!schema) throw new Error(`Unknown collection: ${collection}`);
    return schema;
  }

  public async getDocument(
    collection: string,
    id: PrimaryKeyValue,
  ): Promise<DocumentRecord | null> {
    this.assertActive();
    this.metrics.recordsExamined++;
    id = PrimaryKeyCodec.normalize(primaryType(this.schema(collection)), id);

    const key = recordKey(collection, id);
    const pending = this.writes.get(key);

    if (pending) return pending.type == "delete" ? null : decodeDocument(pending.data);

    this.metrics.primaryLookups++;
    this.metrics.documentsRetrieved++;

    const bytes = await this.primary.read(this.snapshot.manifest, key, this.metrics);

    this.assertActive();

    return bytes == null ? null : decodeDocument(bytes);
  }

  public async *getDocumentsMany(
    collection: string,
    ids: readonly PrimaryKeyValue[],
    keysOnly = false,
  ): AsyncIterable<QueryRow> {
    this.begin();

    try {
      this.assertActive();

      const keys = new Set(
        ids.map((id) => recordKey(collection, this.normalizeId(collection, id))),
      );

      const committed: string[] = [];

      for (const key of keys) {
        const pending = this.writes.get(key);

        if (!pending) committed.push(key);
        else if (pending.type === "put")
          yield {
            id: parseRecordKey(key)!.id,
            document: keysOnly ? {} : decodeDocument(pending.data),
          };
      }

      this.metrics.primaryLookups += committed.length;

      const memory = this.resources.reserve({});

      const context = this;

      const readWindow = () =>
        Math.max(
          1,
          Math.min(
            8,
            this.limits.maxPendingOperations,
            Math.floor(
              (this.limits.maxQueryWorkingBytes -
                (this.resources.metrics().current.workingBytes ?? 0)) /
                (this.limits.maxDocumentBytes * 6),
            ),
          ),
        );

      async function* read(
        entries: readonly { key: string; ref: string }[],
      ): AsyncIterable<QueryRow> {
        let bytes = 0;

        try {
          const results = await Promise.allSettled(
            entries.map(async (entry) => {
              context.assertActive();

              if (keysOnly) return { id: parseRecordKey(entry.key)!.id, document: {} };

              context.metrics.documentsRetrieved++;

              const document = decodeDocument(
                await context.primary.readObject(entry.ref, {
                  maxBytes: context.limits.maxDocumentBytes,
                }),
              );

              context.assertActive();

              bytes +=
                estimateBytes(
                  document,
                  context.limits.maxQueryWorkingBytes,
                  context.limits.maxDocumentDepth,
                ) + 96;

              memory.resize({ workingBytes: bytes });
              context.metrics.recordsExamined++;

              return { id: parseRecordKey(entry.key)!.id, document };
            }),
          );

          const failed = results.find((result) => result.status === "rejected");

          if (failed?.status === "rejected") throw failed.reason;

          for (const result of results)
            if (result.status === "fulfilled") {
              context.assertActive();
              yield result.value;
            }
        } finally {
          if (context.isActive) memory.resize({});
        }
      }

      try {
        let entries: { key: string; ref: string }[] = [];

        for await (const entry of this.primary.referencesMany(this.snapshot.manifest, committed, {
          signal: this.signal,
          metrics: this.metrics,
        })) {
          entries.push(entry);

          if (entries.length >= readWindow()) {
            yield* read(entries);
            entries = [];
          }
        }

        if (entries.length) yield* read(entries);
      } finally {
        memory.release();
      }
    } finally {
      this.end();
    }
  }

  private decodeIndexEntry(
    schema: CollectionDefinition,
    indexName: string,
    key: Uint8Array,
    id: PrimaryKeyValue,
  ): QueryRow {
    const index = schema.indexes.find((item) => item.name === indexName)!;
    const parts = indexFields(index);

    const decoded = decodeSecondaryKey(
      key,
      parts.map((part) => ({
        type: fieldDefinition(schema, part.field)!.type as "string" | "number" | "boolean" | "date",
        order: part.order,
        nullable: fieldDefinition(schema, part.field)!.nullable === true,
      })),
      index.unique ? undefined : primaryType(schema),
    );

    if (decoded.id !== undefined && primaryIdentity(decoded.id) !== primaryIdentity(id))
      throw new Error("Index identifier suffix mismatch");

    return {
      id,
      document: Object.fromEntries(parts.map((part, i) => [part.field, decoded.values[i]])),
    };
  }

  private ambiguousIndexStrings(schema: CollectionDefinition, document: DocumentRecord): boolean {
    return Object.entries(document).some(
      ([field, value]) =>
        !fieldDefinition(schema, field)?.primary &&
        typeof value === "string" &&
        value.includes("\ufffd"),
    );
  }

  public async *lookupMany(
    collection: string,
    indexName: string,
    prefixes: readonly (readonly IndexScalar[])[],
    indexOnly = false,
    scanFallback = false,
    indexPredicate?: QueryPredicate,
  ): AsyncIterable<QueryRow> {
    this.assertActive();

    if (!prefixes.length) return;

    if (prefixes.length > 4096) throw new Error("Lookup batch limit exceeded");

    if (indexName === "$primary") {
      if (indexOnly) this.metrics.indexOnlyExecutions++;

      const ids: PrimaryKeyValue[] = [];

      for (const prefix of prefixes) {
        let id: PrimaryKeyValue;

        try {
          const candidate =
            typeof prefix[0] === "string" ? Buffer.from(prefix[0]).toString("utf8") : prefix[0];

          id = this.normalizeId(collection, candidate as PrimaryKeyValue);
        } catch (error) {
          if (error instanceof TypeError) continue;
          throw error;
        }

        if (!indexPredicate || evaluatePredicate(this.schema(collection), {}, indexPredicate, id))
          ids.push(id);
      }

      for await (const row of this.getDocumentsMany(collection, ids, indexOnly)) {
        if (!indexOnly && indexPredicate) this.metrics.lateMaterializationFetches++;
        yield row;
      }

      return;
    }

    this.begin();

    const lookupScope = this.resources.child({});
    const entryMemory = lookupScope.reserve({});

    try {
      const schema = this.schema(collection);

      const schemaChanged =
        collectionSchemaSignature(this.snapshot.manifest.catalog.get(collection)) !==
        collectionSchemaSignature(schema);

      const index = schema.indexes.find((index) => index.name === indexName);

      if (!index) throw new Error(`Unknown index: ${collection}/${indexName}`);

      const fields = indexFields(index);
      const wanted = new Set<string>();

      const keyMemory = lookupScope.reserve({});

      let keyBytes = 0;

      for (const prefix of prefixes) {
        const key = Buffer.from(encodeSecondaryKey(prefix)).toString("hex");
        keyBytes += key.length * 4 + 128;

        keyMemory.resize({ workingBytes: keyBytes });
        wanted.add(key);
      }

      if (schemaChanged || scanFallback) {
        for await (const row of this.scanCollection(collection)) {
          const values = fields
            .slice(0, prefixes[0]!.length)
            .map((part) =>
              indexedValue(row.document, part.field, fieldDefinition(schema, part.field), row.id),
            );

          if (values.some((value) => value === undefined)) continue;

          if (wanted.has(Buffer.from(encodeSecondaryKey(values as IndexScalar[])).toString("hex")))
            yield row;
        }

        return;
      }

      if (indexOnly) this.metrics.indexOnlyExecutions++;

      for (const { id, write } of this.pendingFor(collection).values()) {
        this.assertActive();

        if (write.type !== "put") continue;

        const document = decodeDocument(write.data);

        const values = fields
          .slice(0, prefixes[0]!.length)
          .map((part) =>
            indexedValue(document, part.field, fieldDefinition(schema, part.field), id),
          );

        if (values.some((value) => value === undefined)) continue;

        if (wanted.has(Buffer.from(encodeSecondaryKey(values as IndexScalar[])).toString("hex"))) {
          entryMemory.resize({ workingBytes: estimateBytes(document) + 96 });
          yield { id, document };
        }
      }

      this.metrics.secondaryIndexLookups++;

      let ids: PrimaryKeyValue[] = [];

      const pending = this.pendingFor(collection);

      for await (const entry of this.secondary.lookupMany(
        this.snapshot.manifest,
        collection,
        indexName,
        prefixes,
        { signal: this.signal, metrics: this.metrics },
      )) {
        if (pending.has(primaryIdentity(entry.id))) continue;

        if (indexPredicate) {
          const candidate = this.decodeIndexEntry(schema, indexName, entry.key, entry.id);
          entryMemory.resize({ workingBytes: estimateBytes(candidate) });
          if (!evaluatePredicate(schema, candidate.document, indexPredicate, entry.id)) continue;
        }

        if (indexOnly) {
          let row = this.decodeIndexEntry(schema, indexName, entry.key, entry.id);

          if (this.ambiguousIndexStrings(schema, row.document)) {
            const document = await this.getDocument(collection, entry.id);
            if (!document) throw new Error("Index references missing document");
            row = { id: entry.id, document };
          }

          entryMemory.resize({ workingBytes: estimateBytes(row) });

          yield row;
          continue;
        }

        ids.push(entry.id);

        if (ids.length === 64) {
          for await (const row of this.getDocumentsMany(collection, ids)) {
            if (indexPredicate) this.metrics.lateMaterializationFetches++;
            yield row;
          }

          ids = [];
        }
      }

      if (ids.length)
        for await (const row of this.getDocumentsMany(collection, ids)) {
          if (indexPredicate) this.metrics.lateMaterializationFetches++;
          yield row;
        }
    } finally {
      lookupScope.close();
      this.end();
    }
  }

  private pendingFor(
    collection: string,
  ): Map<string, { id: PrimaryKeyValue; write: PendingWrite }> {
    const cached = this.pendingCollections.get(collection);

    if (cached) return cached;

    const result = new Map<string, { id: PrimaryKeyValue; write: PendingWrite }>();
    const memory = this.resources.reserve({});

    let bytes = 0;

    for (const [key, write] of this.writes) {
      const parsed = parseRecordKey(key);

      if (parsed?.collection == collection) {
        this.metrics.pendingWritesExamined++;

        const identity = primaryIdentity(parsed.id);

        bytes += identity.length * 2 + 128;

        memory.resize({ workingBytes: bytes });
        result.set(identity, { id: parsed.id, write });
      }
    }

    this.pendingCollections.set(collection, result);
    return result;
  }

  private async *scanCollectionRows(
    collection: string,
    options: {
      readonly direction?: "ASC" | "DESC";
      readonly limit?: number;
      readonly signal?: AbortSignal;
    } = {},
    range?: LogicalIndexRange,
    keysOnly = false,
  ): AsyncIterable<QueryRow> {
    this.begin();

    try {
      this.schema(collection);

      const limit = options.limit ?? Number.MAX_SAFE_INTEGER;

      if (!Number.isSafeInteger(limit) || limit < 0) throw new Error("Invalid query limit");

      if (limit == 0) return;

      const direction = options.direction ?? "ASC";

      if (direction != "ASC" && direction != "DESC") throw new Error("Invalid scan direction");

      const type = primaryType(this.schema(collection));

      const matches = (id: PrimaryKeyValue) =>
        !range ||
        Object.entries(range).every(([op, value]) => {
          if (value === undefined) return true;
          const c = PrimaryKeyCodec.compare(type, id, value);
          return op === "gt" ? c > 0 : op === "gte" ? c >= 0 : op === "lt" ? c < 0 : c <= 0;
        });

      const bounds: { gt?: Uint8Array; gte?: Uint8Array; lt?: Uint8Array; lte?: Uint8Array } = {};

      for (const op of ["gt", "gte", "lt", "lte"] as const) {
        const value = range?.[op];

        if (value !== undefined)
          bounds[op] = new TextEncoder().encode(
            recordKey(collection, PrimaryKeyCodec.normalize(type, value)),
          );
      }

      const pending = this.pendingFor(collection);

      const pendingRows = [...pending]
        .filter(([, { id, write }]) => write.type == "put" && matches(id))
        .map(([, { id, write }]) => ({
          id,
          key: new TextEncoder().encode(recordKey(collection, id)),
          document: keysOnly ? {} : decodeDocument((write as { data: Uint8Array }).data),
        }))
        .sort((a, b) => compareBytes(a.key, b.key) * (direction == "ASC" ? 1 : -1));

      const prefix = new TextEncoder().encode(`${RECORD_PREFIX}${collection}/`);

      const end = prefixSuccessor(prefix);

      const committed = this.primary
        .scanReferences(this.snapshot.manifest.primaryRoot, {
          ...(bounds.gt || bounds.gte ? {} : { gte: prefix }),
          ...(bounds.lt || bounds.lte || end == null ? {} : { lt: end }),
          ...bounds,
          direction,
          signal: this.signal,
          metrics: this.metrics,
        })
        [Symbol.asyncIterator]();

      try {
        let next = await committed.next();
        let pendingIndex = 0;

        let emitted = 0;

        while ((!next.done || pendingIndex < pendingRows.length) && emitted < limit) {
          if (options.signal?.aborted) throw options.signal.reason ?? new Error("Query cancelled");
          this.assertActive();

          while (!next.done) {
            const parsed = parseRecordKey(next.value.key);
            if (parsed && !pending.has(primaryIdentity(parsed.id))) break;
            next = await committed.next();
          }

          if (next.done && pendingIndex >= pendingRows.length) break;

          const staged = pendingRows[pendingIndex];
          const committedKey = next.done ? undefined : new TextEncoder().encode(next.value.key);

          const usePending =
            staged != null &&
            (committedKey == null ||
              compareBytes(staged.key, committedKey) * (direction == "ASC" ? 1 : -1) <= 0);

          let row: QueryRow;

          if (usePending) {
            row = { id: staged.id, document: staged.document };
            pendingIndex++;
          } else {
            const parsed = parseRecordKey(next.value.key);

            if (!parsed) throw new Error("Invalid record reference in collection scan");
            if (!keysOnly) this.metrics.documentsRetrieved++;

            row = {
              id: parsed.id,
              document: keysOnly
                ? {}
                : decodeDocument(await this.primary.readObject(next.value.ref)),
            };

            next = await committed.next();
          }

          this.metrics.recordsExamined++;
          this.metrics.recordsReturned++;

          emitted++;

          yield row;
        }
      } finally {
        await committed.return?.();
      }
    } finally {
      this.end();
    }
  }

  private pendingIndexEntries(
    collection: string,
    indexName: string,
    options: SecondaryIndexScanOptions,
    resources = this.resources,
  ): Array<{ key: Uint8Array; row: QueryRow }> {
    const schema = this.schema(collection);
    const index = schema.indexes.find((item) => item.name == indexName);

    if (!index) throw new Error(`Unknown index: ${collection}/${indexName}`);

    const parts = indexFields(index);
    const orders = parts.map((part) => part.order);

    const bounds = secondaryIndexBounds(index, options);

    const matches = (key: Uint8Array) =>
      (bounds.gt == null || compareBytes(key, bounds.gt) > 0) &&
      (bounds.gte == null || compareBytes(key, bounds.gte) >= 0) &&
      (bounds.lt == null || compareBytes(key, bounds.lt) < 0) &&
      (bounds.lte == null || compareBytes(key, bounds.lte) <= 0);

    const result: Array<{ key: Uint8Array; row: QueryRow }> = [];
    const memory = resources.reserve({});

    let bytes = 0;

    for (const { id, write } of this.pendingFor(collection).values()) {
      this.metrics.pendingWritesExamined++;

      if (write.type != "put") continue;

      this.metrics.recordsExamined++;

      const document = decodeDocument(write.data);
      const values: IndexScalar[] = [];

      let missing = false;

      for (const part of parts) {
        const item = indexedValue(document, part.field, fieldDefinition(schema, part.field), id);

        if (item === undefined) {
          missing = true;
          break;
        }

        values.push(item);
      }

      if (missing) continue;

      const key = encodeSecondaryKey(values, index.unique ? undefined : id, orders);

      if (matches(key)) {
        bytes +=
          estimateBytes(document, this.limits.maxQueryWorkingBytes, this.limits.maxDocumentDepth) +
          key.byteLength +
          String(id).length * 2;

        memory.resize({ workingBytes: bytes });
        result.push({ key, row: { id, document } });
      }
    }

    return result;
  }

  private async *scanIndexRows(
    collection: string,
    indexName: string,
    options: SecondaryIndexScanOptions = {},
    indexOnly = false,
  ): AsyncIterable<QueryRow> {
    this.begin();
    const indexScope = this.resources.child({});
    const decodedMemory = indexScope.reserve({});

    try {
      const schema = this.schema(collection);

      if (!schema.indexes.some((index) => index.name == indexName))
        throw new Error(`Index is not available in captured snapshot: ${collection}/${indexName}`);

      if (
        this.options.accessPolicy === "require-index" &&
        !(options.eq !== undefined && (!Array.isArray(options.eq) || options.eq.length)) &&
        !options.prefix?.length &&
        !hasLogicalRange(options.range) &&
        !options.gt?.length &&
        !options.gte?.length &&
        !options.lt?.length &&
        !options.lte?.length
      )
        throw new IndexRequiredError(collection, "unrestricted secondary scan");

      const previous = this.snapshot.manifest.catalog.get(collection);

      if (collectionSchemaSignature(previous) !== collectionSchemaSignature(schema)) {
        if (this.options.accessPolicy === "require-index")
          throw new IndexRequiredError(
            collection,
            "schema differs from captured snapshot; commit schema changes first",
          );

        const index = schema.indexes.find((item) => item.name == indexName);

        if (!index) throw new Error(`Unknown index: ${collection}/${indexName}`);

        const parts = indexFields(index);
        const bounds = secondaryIndexBounds(index, options);

        const entries: Array<{ key: Uint8Array; row: QueryRow }> = [];
        const memory = indexScope.reserve({});

        let bytes = 0;

        for await (const row of this.scanCollection(collection, { signal: options.signal })) {
          const values = parts.map((part) =>
            indexedValue(row.document, part.field, fieldDefinition(schema, part.field), row.id),
          );

          if (values.some((value) => value === undefined)) continue;

          const key = encodeSecondaryKey(
            values as IndexScalar[],
            index.unique ? undefined : row.id,
            parts.map((part) => part.order),
          );

          if (
            (bounds.gt == null || compareBytes(key, bounds.gt) > 0) &&
            (bounds.gte == null || compareBytes(key, bounds.gte) >= 0) &&
            (bounds.lt == null || compareBytes(key, bounds.lt) < 0) &&
            (bounds.lte == null || compareBytes(key, bounds.lte) <= 0)
          ) {
            bytes +=
              estimateBytes(
                row,
                this.limits.maxQueryWorkingBytes,
                this.limits.maxDocumentDepth + 2,
              ) + key.byteLength;
            memory.resize({ workingBytes: bytes });
            entries.push({ key, row });
          }
        }

        const limit = options.limit ?? Number.MAX_SAFE_INTEGER;

        if (!Number.isSafeInteger(limit) || limit < 0) throw new Error("Invalid query limit");

        entries.sort((a, b) => compareBytes(a.key, b.key) * (options.direction == "DESC" ? -1 : 1));

        for (const entry of entries.slice(0, limit)) yield entry.row;

        return;
      }

      const limit = options.limit ?? Number.MAX_SAFE_INTEGER;

      if (!Number.isSafeInteger(limit) || limit < 0) throw new Error("Invalid query limit");

      if (limit == 0) return;

      if (indexOnly) this.metrics.indexOnlyExecutions++;

      const direction = options.direction ?? "ASC";
      const pending = this.pendingFor(collection);

      const staged = this.pendingIndexEntries(collection, indexName, options, indexScope).sort(
        (a, b) => compareBytes(a.key, b.key) * (direction == "ASC" ? 1 : -1),
      );

      const committed = this.secondary
        .scanIds(this.snapshot.manifest, collection, indexName, {
          ...options,
          limit: undefined,
          signal: this.signal,
          metrics: this.metrics,
        })
        [Symbol.asyncIterator]();

      try {
        let next = await committed.next();

        let stagedIndex = 0;
        let emitted = 0;

        while ((!next.done || stagedIndex < staged.length) && emitted < limit) {
          if (options.signal?.aborted) throw options.signal.reason ?? new Error("Query cancelled");

          this.assertActive();

          while (!next.done && pending.has(primaryIdentity(next.value.id)))
            next = await committed.next();

          if (next.done && stagedIndex >= staged.length) break;

          const pendingEntry = staged[stagedIndex];

          const usePending =
            pendingEntry != null &&
            (next.done ||
              compareBytes(pendingEntry.key, next.value.key) * (direction == "ASC" ? 1 : -1) <= 0);

          let row: QueryRow;

          if (usePending) {
            row = pendingEntry.row;
            stagedIndex++;
          } else {
            let document: DocumentRecord | null;

            if (indexOnly) {
              document = this.decodeIndexEntry(
                schema,
                indexName,
                next.value.key,
                next.value.id,
              ).document;

              if (this.ambiguousIndexStrings(schema, document))
                document = await this.getDocument(collection, next.value.id);
            } else document = await this.getDocument(collection, next.value.id);

            if (document == null)
              throw new Error(`Index references missing record: ${collection}/${next.value.id}`);

            row = { id: next.value.id, document };
            next = await committed.next();
          }

          if (indexOnly) decodedMemory.resize({ workingBytes: estimateBytes(row) });
          this.metrics.recordsReturned++;

          emitted++;
          yield row;
        }
      } finally {
        await committed.return?.();
      }

      void schema;
    } finally {
      indexScope.close();
      this.end();
    }
  }
}
