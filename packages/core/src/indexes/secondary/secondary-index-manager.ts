import type { StorageKeyManager } from "../../security/storage-key-manager.js";
import {
  normalizePhysicalStorage,
  type PublicStorageContext,
} from "../../physical/public-boundary.js";
import type { RecordStorageStrategy } from "../../physical/contracts/record-storage-strategy.js";
import {
  primaryIdentity,
  decodePrimaryIdentity,
  type PrimaryKeyValue,
  PrimaryKeyCodec,
} from "../../generation/primary-key.js";
import { type ResourceScope, type ResourceLimits } from "../../resources/resource-manager.js";
import type { StorageDriver } from "@duraxis/storage";
import type { Manifest } from "../../commit/metadata-models.js";
import type { PendingWrite } from "../../transactions/transaction.js";
import {
  RECORD_PREFIX,
  indexedValue,
  indexFields,
  fieldDefinition,
  indexId,
  parseRecordKey,
  type CollectionDefinition,
  type DocumentRecord,
  type SecondaryIndexDefinition,
  type IndexScalar,
} from "../../catalog/collection-schema-model.js";
import {
  compareBytes,
  encodeSecondaryKey,
  prefixSuccessor,
  type EncodedIndexBounds,
} from "../index-key.js";
import { PrimaryIndex } from "../primary/primary-index.js";
import type { PhysicalStorageContext } from "../../physical/contracts/physical-storage-context.js";
import { BPlusTree } from "../bptree/bptree.js";
import { BPlusTreeNodeStore } from "../bptree/bptree-node-store.js";
import type { BatchOperation, BPlusTreeNodeIO, ScanMetrics } from "../bptree/bptree-node.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

interface RecordChange {
  readonly recordId: PrimaryKeyValue;
  readonly previous?: DocumentRecord;
  readonly next?: DocumentRecord;
}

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

export interface SecondaryIndexLogicalRange {
  readonly gt?: IndexScalar;
  readonly gte?: IndexScalar;
  readonly lt?: IndexScalar;
  readonly lte?: IndexScalar;
}

export interface SecondaryIndexEntry {
  readonly id: PrimaryKeyValue;
  readonly key: Uint8Array;
}

function valuesFor(
  schema: CollectionDefinition,
  index: SecondaryIndexDefinition,
  document: DocumentRecord,
  id: PrimaryKeyValue,
): readonly IndexScalar[] | undefined {
  const values: IndexScalar[] = [];
  for (const part of indexFields(index)) {
    const value = indexedValue(document, part.field, fieldDefinition(schema, part.field), id);
    if (value === undefined) return undefined;
    values.push(value);
  }
  return values;
}

function entryKey(
  index: SecondaryIndexDefinition,
  values: readonly IndexScalar[],
  id: PrimaryKeyValue,
): Uint8Array {
  return encodeSecondaryKey(
    values,
    index.unique ? undefined : id,
    indexFields(index).map((p) => p.order),
  );
}

function keyId(key: Uint8Array): string {
  return Buffer.from(key).toString("hex");
}

function hasValue(value: unknown): boolean {
  return value !== undefined;
}

export function secondaryIndexBounds(
  index: SecondaryIndexDefinition,
  options: SecondaryIndexScanOptions,
): EncodedIndexBounds {
  const hasEquality = options.eq !== undefined;

  const tupleBounds = [options.gt, options.gte, options.lt, options.lte].filter(
    (value): value is readonly IndexScalar[] => value !== undefined,
  );

  if (hasEquality && (options.prefix || options.range || tupleBounds.length))
    throw new Error("Equality cannot be combined with index ranges");

  if (options.range && tupleBounds.length)
    throw new Error("Use either range or tuple range shorthands");

  const orders = indexFields(index).map((part) => part.order);

  const encode = (values: readonly IndexScalar[]) => {
    if (values.length == 0 || values.length > orders.length)
      throw new Error("Invalid compound key arity");

    return encodeSecondaryKey(values, undefined, orders.slice(0, values.length));
  };

  if (hasEquality) {
    const values = Array.isArray(options.eq) ? options.eq : [options.eq as IndexScalar];

    const start = encode(values);
    const end = prefixSuccessor(start);

    return { gte: start, ...(end == null ? {} : { lt: end }) };
  }

  let prefix = options.prefix ?? [];
  let range = options.range;

  if (tupleBounds.length) {
    if (options.prefix) throw new Error("Tuple range shorthands already contain their prefix");

    const arity = tupleBounds[0]!.length;

    if (arity == 0 || tupleBounds.some((value) => value.length != arity))
      throw new Error("Index range arity mismatch");

    prefix = tupleBounds[0]!.slice(0, -1);

    const encodedPrefix = prefix.length ? encode(prefix) : new Uint8Array();

    for (const value of tupleBounds.slice(1)) {
      const other = value.slice(0, -1);
      const encoded = other.length ? encode(other) : new Uint8Array();

      if (compareBytes(encodedPrefix, encoded) != 0)
        throw new Error("Compound range bounds must share an equality prefix");
    }

    range = {
      ...(options.gt ? { gt: options.gt.at(-1)! } : {}),
      ...(options.gte ? { gte: options.gte.at(-1)! } : {}),
      ...(options.lt ? { lt: options.lt.at(-1)! } : {}),
      ...(options.lte ? { lte: options.lte.at(-1)! } : {}),
    };
  }

  if (prefix.length > orders.length) throw new Error("Invalid compound prefix arity");

  const bounds: { gte?: Uint8Array; lt?: Uint8Array } = {};

  if (prefix.length) {
    const start = encode(prefix);
    bounds.gte = start;

    const end = prefixSuccessor(start);
    if (end) bounds.lt = end;
  }

  if (!range) return bounds;

  if (prefix.length >= orders.length) throw new Error("Range has no remaining index component");

  if (hasValue(range.gt) && hasValue(range.gte)) throw new Error("Use either gt or gte");

  if (hasValue(range.lt) && hasValue(range.lte)) throw new Error("Use either lt or lte");

  for (const value of [range.gt, range.gte, range.lt, range.lte])
    if (value === null) throw new Error("Null does not support range comparison");

  const componentOrder = orders[prefix.length]!;

  const key = (value: IndexScalar) => encode([...prefix, value]);

  const after = (value: IndexScalar) => {
    const successor = prefixSuccessor(key(value));
    if (!successor) throw new Error("Index bound has no successor");
    return successor;
  };

  if (componentOrder == "ASC") {
    if (range.gte !== undefined) bounds.gte = key(range.gte);
    if (range.gt !== undefined) bounds.gte = after(range.gt);
    if (range.lt !== undefined) bounds.lt = key(range.lt);
    if (range.lte !== undefined) bounds.lt = after(range.lte);
  } else {
    if (range.gte !== undefined) bounds.lt = after(range.gte);
    if (range.gt !== undefined) bounds.lt = key(range.gt);
    if (range.lte !== undefined) bounds.gte = key(range.lte);
    if (range.lt !== undefined) bounds.gte = after(range.lt);
  }

  return bounds;
}

export class UniqueIndexViolationError extends Error {
  constructor(
    readonly collection: string,
    readonly index: string,
  ) {
    super(`Unique index violation: ${collection}/${index}`);

    this.name = "UniqueIndexViolationError";
  }
}

export class SecondaryIndexManager {
  private readonly keys: PhysicalStorageContext;
  private readonly nodes: BPlusTreeNodeIO;
  private readonly primary: PrimaryIndex;
  private readonly records: RecordStorageStrategy;

  constructor(storage: StorageDriver, keys: StorageKeyManager, nodes?: BPlusTreeNodeIO);

  /** @internal */
  constructor(storage: StorageDriver, keys: PublicStorageContext, nodes?: BPlusTreeNodeIO);

  public constructor(
    storage: StorageDriver,
    keys: PublicStorageContext,
    nodes: BPlusTreeNodeIO | undefined = undefined,
  ) {
    keys = normalizePhysicalStorage(keys);

    this.keys = keys;

    if (nodes === undefined) nodes = new BPlusTreeNodeStore(storage, keys);

    this.records = keys.physical.records;
    this.nodes = nodes;
    this.primary = new PrimaryIndex(storage, keys, nodes);
  }

  public async prepare(
    previousManifest: Manifest,
    nextPrimaryRoot: string | null,
    writes: ReadonlyMap<string, PendingWrite>,
    catalog: ReadonlyMap<string, CollectionDefinition>,
    resources?: ResourceScope,
    limits: Readonly<ResourceLimits> | undefined = undefined,
  ): Promise<Map<string, string | null>> {
    const roots = new Map(previousManifest.indexRoots);
    const declared = new Set<string>();
    for (const [collectionName, schema] of catalog) {
      const previousSchema = previousManifest.catalog.get(collectionName);

      let changes: RecordChange[] | undefined;

      for (const index of schema.indexes) {
        const id = indexId(collectionName, index.name);

        const tree = new BPlusTree(
          this.nodes,
          {},
          this.keys.physical.indexes.forIndex?.(id) ?? this.keys.physical.indexes,
        );

        declared.add(id);

        const oldIndex = previousSchema?.indexes.find((item) => item.name == index.name);

        const sameDefinition =
          oldIndex != null &&
          JSON.stringify(indexFields(oldIndex)) == JSON.stringify(indexFields(index)) &&
          oldIndex.unique == index.unique &&
          indexFields(index).every(
            (part) =>
              fieldDefinition(previousSchema!, part.field)?.type ===
              fieldDefinition(schema, part.field)?.type,
          );

        if (!sameDefinition) {
          roots.set(id, await this.rebuild(collectionName, schema, index, nextPrimaryRoot, limits));
          continue;
        }

        if (!roots.has(id)) throw new Error(`Missing committed index root: ${id}`);

        const root = roots.get(id)!;
        const operations: BatchOperation[] = [];
        const released = new Map<string, string>();

        changes ??= await this.collectChanges(previousManifest, collectionName, writes, {
          schema,
          resources,
          limits,
        });

        const indexChanges = changes.filter((change) => {
          const before =
            change.previous === undefined
              ? undefined
              : valuesFor(schema, index, change.previous, change.recordId);
          const after =
            change.next === undefined
              ? undefined
              : valuesFor(schema, index, change.next, change.recordId);
          if (before === undefined || after === undefined) return before !== after;
          return (
            keyId(entryKey(index, before, change.recordId)) !==
            keyId(entryKey(index, after, change.recordId))
          );
        });

        for (const change of indexChanges) {
          if (change.previous === undefined) continue;

          const values = valuesFor(schema, index, change.previous, change.recordId);

          if (values === undefined) continue;

          const key = entryKey(index, values, change.recordId);
          operations.push({ type: "delete", key });

          if (index.unique) released.set(keyId(key), primaryIdentity(change.recordId));
        }

        const planned = new Map<string, string>();
        for (const change of indexChanges) {
          if (change.next === undefined) continue;

          const values = valuesFor(schema, index, change.next, change.recordId);

          if (values === undefined) continue;

          const key = entryKey(index, values, change.recordId);

          if (index.unique) {
            const encoded = keyId(key);
            const owner = planned.get(encoded);

            if (owner != null && owner != primaryIdentity(change.recordId))
              throw new UniqueIndexViolationError(collectionName, index.name);

            planned.set(encoded, primaryIdentity(change.recordId));

            const existing = await tree.get(root, key);

            if (existing != null) {
              const currentOwner = decoder.decode(existing);

              if (
                currentOwner != primaryIdentity(change.recordId) &&
                released.get(encoded) != currentOwner
              )
                throw new UniqueIndexViolationError(collectionName, index.name);
            }
          }

          operations.push({
            type: "put",
            key,
            value: encoder.encode(primaryIdentity(change.recordId)),
          });
        }

        roots.set(id, operations.length == 0 ? root : await tree.batch(root, operations));
      }
    }

    for (const id of [...roots.keys()]) if (!declared.has(id)) roots.delete(id);
    return roots;
  }

  private async collectChanges(
    manifest: Manifest,
    collection: string,
    writes: ReadonlyMap<string, PendingWrite>,
    context: {
      readonly schema: CollectionDefinition;
      readonly resources?: ResourceScope;
      readonly limits?: Readonly<ResourceLimits>;
    },
  ): Promise<RecordChange[]> {
    const { schema, resources, limits } = context;
    const changes: RecordChange[] = [];
    const memory = resources?.reserve({});

    let bytes = 0;

    for (const [key, operation] of writes) {
      const parsed = parseRecordKey(key);

      if (parsed == null || parsed.collection != collection) continue;

      const previousRef = await this.primary.getReference(manifest, key);

      const previousData =
        previousRef == null
          ? undefined
          : await this.primary.readObject(previousRef, {
              document: true,
              schema,
              ...(limits
                ? {
                    maxBytes: limits.maxStorageReadBytes,
                    maxDocumentBytes: limits.maxDocumentBytes,
                    decoding: {
                      schema,
                      limits: {
                        logicalDocumentBytes: limits.maxDocumentBytes,
                        persistedBytes: limits.maxStorageReadBytes,
                        structuralBytes:
                          limits.maxDocumentBytes * 16 + limits.maxDocumentDepth * 128,
                        structuralDepth: limits.maxDocumentDepth,
                      },
                    },
                  }
                : {}),
            });

      bytes +=
        512 +
        (previousData?.byteLength ?? 0) * 8 +
        (operation.type == "put" ? operation.data.byteLength * 8 : 0);

      memory?.resize({ workingBytes: bytes });

      changes.push({
        recordId: parsed.id,
        previous:
          previousRef == null
            ? undefined
            : this.records.decode(
                previousData!,
                limits?.maxDocumentBytes,
                {
                  schema,
                  limits: limits
                    ? {
                        logicalDocumentBytes: limits.maxDocumentBytes,
                        persistedBytes: limits.maxStorageReadBytes,
                        structuralBytes:
                          limits.maxDocumentBytes * 16 + limits.maxDocumentDepth * 128,
                        structuralDepth: limits.maxDocumentDepth,
                      }
                    : undefined,
                },
                resources,
              ),
        next:
          operation.type == "put"
            ? this.records.decode(
                operation.data,
                limits?.maxDocumentBytes,
                {
                  schema,
                  limits: limits
                    ? {
                        logicalDocumentBytes: limits.maxDocumentBytes,
                        persistedBytes: limits.maxStorageReadBytes,
                        structuralBytes:
                          limits.maxDocumentBytes * 16 + limits.maxDocumentDepth * 128,
                        structuralDepth: limits.maxDocumentDepth,
                      }
                    : undefined,
                },
                resources,
              )
            : undefined,
      });
    }

    return changes;
  }

  private async rebuild(
    collection: string,
    schema: CollectionDefinition,
    index: SecondaryIndexDefinition,
    primaryRoot: string | null,
    limits: Readonly<ResourceLimits> | undefined = undefined,
  ): Promise<string | null> {
    const tree = new BPlusTree(
      this.nodes,
      {},
      this.keys.physical.indexes.forIndex?.(indexId(collection, index.name)) ??
        this.keys.physical.indexes,
    );

    let root: string | null = null;
    let operations: BatchOperation[] = [];

    const flush = async () => {
      if (operations.length) {
        root = await tree.batch(root, operations);
        operations = [];
      }
    };

    const prefix = encoder.encode(`${RECORD_PREFIX}${collection}/`);
    const end = prefixSuccessor(prefix);

    for await (const entry of this.primary.scanReferences(primaryRoot, {
      gte: prefix,
      ...(end == null ? {} : { lt: end }),
    })) {
      const parsed = parseRecordKey(entry.key);

      if (parsed == null || parsed.collection != collection) continue;

      const values = valuesFor(
        schema,
        index,
        this.records.decode(
          await this.primary.readObject(entry.ref, {
            document: true,
            schema,
            ...(limits
              ? {
                  maxBytes: limits.maxStorageReadBytes,
                  maxDocumentBytes: limits.maxDocumentBytes,
                  decoding: {
                    schema,
                    limits: {
                      logicalDocumentBytes: limits.maxDocumentBytes,
                      persistedBytes: limits.maxStorageReadBytes,
                      structuralBytes: limits.maxDocumentBytes * 16 + limits.maxDocumentDepth * 128,
                      structuralDepth: limits.maxDocumentDepth,
                    },
                  },
                }
              : {}),
          }),
          limits?.maxDocumentBytes,
          limits
            ? {
                schema,
                limits: {
                  logicalDocumentBytes: limits.maxDocumentBytes,
                  persistedBytes: limits.maxStorageReadBytes,
                  structuralBytes: limits.maxDocumentBytes * 16 + limits.maxDocumentDepth * 128,
                  structuralDepth: limits.maxDocumentDepth,
                },
              }
            : { schema },
        ),
        parsed.id,
      );

      if (values === undefined) continue;

      const key = entryKey(index, values, parsed.id);

      if (index.unique) {
        await flush();
        const existing = await tree.get(root, key);

        if (existing != null && decoder.decode(existing) != primaryIdentity(parsed.id))
          throw new UniqueIndexViolationError(collection, index.name);
      }

      operations.push({ type: "put", key, value: encoder.encode(primaryIdentity(parsed.id)) });

      if (operations.length >= 256) await flush();
    }

    await flush();
    return root;
  }

  private resolve(manifest: Manifest, collection: string, indexName: string) {
    const schema = manifest.catalog.get(collection);
    const index = schema?.indexes.find((item) => item.name == indexName);

    if (!schema || !index) throw new Error(`Unknown index: ${collection}/${indexName}`);

    const id = indexId(collection, indexName);

    if (!manifest.indexRoots.has(id)) throw new Error(`Missing committed index root: ${id}`);

    return { schema, index, root: manifest.indexRoots.get(id)! };
  }

  public async *scanIds(
    manifest: Manifest,
    collection: string,
    indexName: string,
    options: SecondaryIndexScanOptions = {},
  ): AsyncIterable<SecondaryIndexEntry> {
    const { index, root } = this.resolve(manifest, collection, indexName);
    const limit = options.limit ?? Number.MAX_SAFE_INTEGER;

    if (!Number.isSafeInteger(limit) || limit < 0) throw new Error("Invalid query limit");

    if (root == null || limit == 0) return;

    const tree = new BPlusTree(
      this.nodes,
      {},
      this.keys.physical.indexes.forIndex?.(indexId(collection, indexName)) ??
        this.keys.physical.indexes,
    );

    const bounds = secondaryIndexBounds(index, options);

    for await (const entry of tree.scan(root, {
      ...bounds,
      direction: options.direction,
      limit,
      signal: options.signal,
      metrics: options.metrics,
    }))
      yield { id: decodePrimaryIdentity(decoder.decode(entry.value)), key: entry.key };
  }

  public async lookupIds(
    manifest: Manifest,
    collection: string,
    indexName: string,
    value: IndexScalar | readonly IndexScalar[],
    limit = 100,
  ): Promise<PrimaryKeyValue[]> {
    const ids: PrimaryKeyValue[] = [];

    for await (const entry of this.scanIds(manifest, collection, indexName, { eq: value, limit }))
      ids.push(entry.id);

    return ids;
  }

  public async *lookupMany(
    manifest: Manifest,
    collection: string,
    indexName: string,
    prefixes: readonly (readonly IndexScalar[])[],
    options: { signal?: AbortSignal; metrics?: ScanMetrics } = {},
  ): AsyncIterable<SecondaryIndexEntry> {
    const { index, root } = this.resolve(manifest, collection, indexName);
    const ranges = prefixes.map((prefix) => secondaryIndexBounds(index, { prefix }));

    for await (const entry of new BPlusTree(
      this.nodes,
      {},
      this.keys.physical.indexes.forIndex?.(indexId(collection, indexName)) ??
        this.keys.physical.indexes,
    ).scanMany(root, ranges, options))
      yield { id: decodePrimaryIdentity(decoder.decode(entry.value)), key: entry.key };
  }
}
