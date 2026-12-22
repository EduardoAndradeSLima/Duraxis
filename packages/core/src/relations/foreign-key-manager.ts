import { storedSchema } from "../security/encrypted-document.js";
import type { StorageKeyManager } from "../security/storage-key-manager.js";
import {
  normalizePhysicalStorage,
  type PublicStorageContext,
} from "../physical/public-boundary.js";
import { standalonePhysicalStorage } from "../physical/public-boundary.js";
import type { RecordStorageStrategy } from "../physical/contracts/record-storage-strategy.js";
import {
  ResourceExhaustedError,
  resourceLimits,
  estimateBytes,
  type ResourceScope,
  type ResourceLimits,
} from "../resources/resource-manager.js";
import type { BPlusTreeNodeIO } from "../indexes/bptree/bptree-node.js";
import { IndexRequiredError } from "../query/planner/access-policy.js";
import {
  PrimaryKeyCodec,
  primaryIdentity,
  type PrimaryKeyValue,
} from "../generation/primary-key.js";
import { generateDocumentValues, jsonValuesEqual } from "../generation/generated-value.js";
import { primaryType } from "../catalog/collection-schema-model.js";
import { prefixSuccessor } from "../indexes/index-key.js";
import type { StorageDriver } from "@duraxis/storage";
import {
  RECORD_PREFIX,
  fieldDefinition,
  indexFields,
  normalizeCollection,
  parseRecordKey,
  recordKey,
  validateDocument,
  type CollectionDefinition,
  type DocumentRecord,
  type ForeignKeyDefinition,
} from "../catalog/collection-schema-model.js";
import type { Snapshot } from "../commit/metadata-models.js";
import {
  InvalidForeignKeyDefinitionError,
  ReferencedRecordNotFoundError,
  ReferencedRecordRestrictedError,
} from "../errors/foreign-key.error.js";
import { PrimaryIndex } from "../indexes/primary/primary-index.js";
import { SecondaryIndexManager } from "../indexes/secondary/secondary-index-manager.js";
import type { PhysicalStorageContext } from "../physical/contracts/physical-storage-context.js";
import type { RecordReadRepresentation } from "../physical/contracts/physical-codec.js";
import type { PendingWrite } from "../transactions/transaction.js";

const MAX_CASCADE_OPERATIONS = 100_000;

interface ForeignKeyPreparationOptions {
  readonly limits?: Readonly<ResourceLimits>;
  readonly requireIndex?: boolean;
  readonly resources?: ResourceScope;
  readonly maxCandidates?: number;
  readonly signal?: AbortSignal;
  readonly catalog?: ReadonlyMap<string, CollectionDefinition>;
  readonly reference?: RecordReadRepresentation;
  readonly authenticatedReference?: string;
}
interface IncomingForeignKey {
  readonly collection: string;
  readonly schema: CollectionDefinition;
  readonly foreignKey: ForeignKeyDefinition;
  readonly index: string;
}

export class ForeignKeyManager {
  readonly #primary: PrimaryIndex;
  readonly #records: RecordStorageStrategy;
  readonly #secondary: SecondaryIndexManager;
  readonly #keys: PhysicalStorageContext;

  constructor(storage: StorageDriver, keys?: StorageKeyManager, nodes?: BPlusTreeNodeIO);
  /** @internal */
  constructor(storage: StorageDriver, keys?: PublicStorageContext, nodes?: BPlusTreeNodeIO);

  public constructor(
    storage: StorageDriver,
    keys: PublicStorageContext = standalonePhysicalStorage(),
    nodes?: BPlusTreeNodeIO,
  ) {
    keys = normalizePhysicalStorage(keys);

    this.#keys = keys;
    this.#records = keys.physical.records;
    this.#primary = new PrimaryIndex(storage, keys, nodes);
    this.#secondary = new SecondaryIndexManager(storage, keys, nodes);
  }

  public async prepare(
    snapshot: Snapshot,
    sourceWrites: ReadonlyMap<string, PendingWrite>,
    sourceCatalog: ReadonlyMap<string, CollectionDefinition>,
    targetWrites?: Map<string, PendingWrite>,
    clock: () => Date = () => new Date(),
    options: ForeignKeyPreparationOptions = {},
  ): Promise<Map<string, PendingWrite>> {
    const catalog = this.validateCatalog(sourceCatalog);
    options = { ...options, catalog };
    const writes = targetWrites ?? new Map<string, PendingWrite>(sourceWrites);

    const incoming = this.incoming(catalog);
    let candidates = 0;
    const examine = () => {
      options.signal?.throwIfAborted();
      if (++candidates > (options.maxCandidates ?? MAX_CASCADE_OPERATIONS))
        throw new ResourceExhaustedError(
          "foreignKeyCandidates",
          options.maxCandidates ?? MAX_CASCADE_OPERATIONS,
        );
    };
    const queue: Array<{ collection: string; id: PrimaryKeyValue }> = [];
    const visited = new Set<string>();

    for (const [key, operation] of writes) {
      const parsed = parseRecordKey(key);
      if (parsed && operation.type == "delete") queue.push(parsed);
    }

    for (let offset = 0; offset < queue.length; offset++) {
      if (visited.size > MAX_CASCADE_OPERATIONS)
        throw new Error("Foreign-key cascade operation limit exceeded");

      options.signal?.throwIfAborted();
      const parent = queue[offset]!;

      const parentKey = recordKey(parent.collection, parent.id);

      if (visited.has(parentKey)) continue;

      visited.add(parentKey);

      for (const relation of incoming.get(parent.collection) ?? []) {
        const childIds = this.childIds(snapshot, writes, relation, parent.id, options, examine);

        for await (const childId of childIds) {
          const childKey = recordKey(relation.collection, childId);
          const document = await this.finalDocument(
            snapshot,
            writes,
            relation.collection,
            childId,
            options,
          );

          if (
            !document ||
            document[relation.foreignKey.field] == null ||
            primaryIdentity(
              this.foreignValue(
                relation.schema,
                relation.foreignKey.field,
                document[relation.foreignKey.field],
              ),
            ) !== primaryIdentity(parent.id)
          )
            continue;

          switch (relation.foreignKey.onDelete) {
            case "RESTRICT":
              throw new ReferencedRecordRestrictedError(
                relation.collection,
                relation.foreignKey.name,
                `${parent.collection}/${parent.id}`,
              );

            case "CASCADE":
              writes.set(childKey, { type: "delete" });
              queue.push({ collection: relation.collection, id: childId });
              break;

            case "SET_NULL": {
              const memory = options.resources?.reserve({
                workingBytes:
                  estimateBytes(
                    document,
                    options.limits?.maxTransactionWorkingBytes,
                    options.limits?.maxDocumentDepth,
                  ) * 4,
              });

              try {
                const stored = storedSchema(relation.schema);
                const next = await generateDocumentValues(
                  Object.fromEntries(
                    Object.entries(stored.fields ?? {}).filter(([, rule]) => !rule.primary),
                  ),
                  { [relation.foreignKey.field]: null },
                  {
                    limits: options.limits,
                    operation: "update",
                    now: clock(),
                    sequence: async () => {
                      throw new Error("Referential actions cannot allocate sequences");
                    },
                  },
                  document,
                );

                writes.set(childKey, {
                  type: "put",
                  data: await this.#records.prepareDocument(
                    validateDocument(stored, next, options.limits),
                    relation.schema,
                    snapshot.manifest.physicalLayouts?.get(relation.schema.name),
                    options.limits ?? resourceLimits(),
                    options.resources,
                    options.signal,
                  ),
                });
              } finally {
                memory?.release();
              }

              break;
            }
          }
        }
      }
    }

    for (const [key, operation] of writes) {
      const parsed = parseRecordKey(key);

      if (!parsed || operation.type != "put") continue;

      const schema = catalog.get(parsed.collection);

      if (!schema)
        throw new InvalidForeignKeyDefinitionError(`Unknown collection: ${parsed.collection}`);

      const document = this.decodeRecord(operation.data, schema, options);

      await this.validateReferences(snapshot, writes, schema, document, options);
    }

    return writes;
  }

  public async validateReferences(
    snapshot: Snapshot,
    writes: ReadonlyMap<string, PendingWrite>,
    schema: CollectionDefinition,
    document: DocumentRecord,
    options: ForeignKeyPreparationOptions = {},
  ): Promise<void> {
    for (const foreignKey of schema.foreignKeys ?? []) {
      const definition = fieldDefinition(schema, foreignKey.field)!;
      const value = document[foreignKey.field];

      if (value == null) {
        if (value === null && definition.nullable) continue;

        if (value === undefined && !definition.required) continue;

        throw new ReferencedRecordNotFoundError(schema.name, foreignKey.name, String(value));
      }

      if (
        (typeof value !== "string" && typeof value !== "number") ||
        !(await this.finalRecordExists(
          snapshot,
          writes,
          foreignKey.references.collection,
          this.foreignValue(schema, foreignKey.field, value),
          options,
        ))
      )
        throw new ReferencedRecordNotFoundError(
          schema.name,
          foreignKey.name,
          `${foreignKey.references.collection}/${String(value)}`,
        );
    }
  }

  private foreignValue(
    schema: CollectionDefinition,
    field: string,
    value: unknown,
  ): PrimaryKeyValue {
    return PrimaryKeyCodec.fromStored(
      fieldDefinition(schema, field)!.type as "string" | "number" | "date",
      value,
    );
  }

  private validateCatalog(
    source: ReadonlyMap<string, CollectionDefinition>,
  ): Map<string, CollectionDefinition> {
    const catalog = new Map<string, CollectionDefinition>();
    try {
      for (const [name, definition] of source) catalog.set(name, normalizeCollection(definition));
    } catch (cause) {
      throw new InvalidForeignKeyDefinitionError(
        cause instanceof Error ? cause.message : "Invalid foreign key definition",
      );
    }

    for (const [collection, schema] of catalog)
      for (const foreignKey of schema.foreignKeys ?? []) {
        if (
          catalog.has(foreignKey.references.collection) &&
          fieldDefinition(schema, foreignKey.field)!.type !==
            primaryType(catalog.get(foreignKey.references.collection)!)
        )
          throw new InvalidForeignKeyDefinitionError(
            "Foreign key type must match the referenced primary key type",
          );

        if (!catalog.has(foreignKey.references.collection))
          throw new InvalidForeignKeyDefinitionError(
            `Foreign key ${collection}/${foreignKey.name} references unknown collection ${foreignKey.references.collection}`,
          );
      }

    return catalog;
  }

  private incoming(
    catalog: ReadonlyMap<string, CollectionDefinition>,
  ): Map<string, IncomingForeignKey[]> {
    const result = new Map<string, IncomingForeignKey[]>();
    for (const [collection, schema] of catalog)
      for (const foreignKey of schema.foreignKeys ?? []) {
        const index = schema.indexes.find((candidate) => {
          const parts = indexFields(candidate);
          return parts.length == 1 && parts[0]!.field == foreignKey.field;
        });

        if (!index)
          throw new InvalidForeignKeyDefinitionError(
            `Foreign key ${collection}/${foreignKey.name} has no supporting index`,
          );

        const values = result.get(foreignKey.references.collection) ?? [];

        values.push({ collection, schema, foreignKey, index: index.name });
        result.set(foreignKey.references.collection, values);
      }

    for (const values of result.values())
      values.sort((left, right) =>
        `${left.collection}/${left.foreignKey.name}`.localeCompare(
          `${right.collection}/${right.foreignKey.name}`,
        ),
      );

    return result;
  }

  private async *childIds(
    snapshot: Snapshot,
    writes: ReadonlyMap<string, PendingWrite>,
    relation: IncomingForeignKey,
    parentId: PrimaryKeyValue,
    options: ForeignKeyPreparationOptions,
    examine: () => void,
  ): AsyncIterable<PrimaryKeyValue> {
    const requireIndex = options.requireIndex;
    const memory = options.resources?.reserve({ iterators: 1 });
    let bytes = 0;
    const result = new Map<string, PrimaryKeyValue>();
    const remember = (id: PrimaryKeyValue) => {
      const key = primaryIdentity(id);
      if (!result.has(key)) {
        examine();
        bytes += key.length * 2 + 128;
        memory?.resize({ workingBytes: bytes, iterators: 1 });
      }
      result.set(key, id);
    };
    try {
      const previousSchema = snapshot.manifest.catalog.get(relation.collection);

      if (requireIndex && previousSchema && !jsonValuesEqual(previousSchema, relation.schema))
        throw new IndexRequiredError(
          relation.collection,
          "foreign key schema differs from snapshot",
        );
      const previousIndex = previousSchema?.indexes.find((index) => index.name == relation.index);
      const compatible =
        previousIndex &&
        indexFields(previousIndex).length == 1 &&
        indexFields(previousIndex)[0]!.field == relation.foreignKey.field;

      if (compatible)
        for await (const entry of this.#secondary.scanIds(
          snapshot.manifest,
          relation.collection,
          relation.index,
          { eq: parentId },
        ))
          remember(entry.id);

      if (!compatible) {
        if (requireIndex)
          throw new IndexRequiredError(
            relation.collection,
            "foreign key index is incompatible with snapshot; commit schema changes first",
          );
        const prefix = new TextEncoder().encode(`${RECORD_PREFIX}${relation.collection}/`);
        const end = prefixSuccessor(prefix);

        for await (const entry of this.#primary.scanReferences(snapshot.manifest.primaryRoot, {
          gte: prefix,
          ...(end ? { lt: end } : {}),
        })) {
          const parsed = parseRecordKey(entry.key)!;

          if (
            this.decodeRecord(
              await this.#primary.readObject(entry.ref, {
                document: true,
                maxBytes: options.limits?.maxStorageReadBytes,
                maxDocumentBytes: options.limits?.maxDocumentBytes,
                schema: relation.schema,
                resources: options.resources,
                decoding: this.decodingContext(relation.schema, options.limits),
              }),
              relation.schema,
              options,
            )[relation.foreignKey.field] ===
            (parentId instanceof Date ? parentId.toISOString() : parentId)
          )
            remember(parsed.id);
        }
      }

      for (const [key, operation] of writes) {
        const parsed = parseRecordKey(key);

        if (!parsed || parsed.collection != relation.collection) continue;

        if (operation.type == "delete") result.delete(primaryIdentity(parsed.id));
        else if (
          this.decodeRecord(operation.data, relation.schema, options)[relation.foreignKey.field] ===
          (parentId instanceof Date ? parentId.toISOString() : parentId)
        )
          remember(parsed.id);
        else result.delete(primaryIdentity(parsed.id));
      }

      yield* result.values();
    } finally {
      memory?.release();
    }
  }

  private async finalRecordExists(
    snapshot: Snapshot,
    writes: ReadonlyMap<string, PendingWrite>,
    collection: string,
    id: PrimaryKeyValue,
    options: ForeignKeyPreparationOptions = {},
  ): Promise<boolean> {
    return (await this.finalDocument(snapshot, writes, collection, id, options)) != null;
  }

  private async finalDocument(
    snapshot: Snapshot,
    writes: ReadonlyMap<string, PendingWrite>,
    collection: string,
    id: PrimaryKeyValue,
    options: ForeignKeyPreparationOptions = {},
  ): Promise<DocumentRecord | null> {
    const key = recordKey(collection, id);
    const pending = writes.get(key);

    if (pending)
      return pending.type == "delete"
        ? null
        : this.decodeRecord(pending.data, options.catalog?.get(collection), options);

    const reference = await this.#primary.getReference(snapshot.manifest, key);
    if (reference == null) return null;
    const schema = options.catalog?.get(collection),
      limits = options.limits ?? resourceLimits(),
      representation = this.#keys.physical.references.recordRepresentation?.(reference),
      decodingOptions: ForeignKeyPreparationOptions = {
        ...options,
        ...(representation ? { reference: representation } : {}),
        authenticatedReference: reference,
      },
      stored = await this.#primary.readObject(reference, {
        document: true,
        entity: collection,
        maxBytes: limits.maxStorageReadBytes,
        maxDocumentBytes: limits.maxDocumentBytes,
        ...(schema ? { schema } : {}),
        resources: options.resources,
        decoding: this.decodingContext(schema, limits, decodingOptions),
      });
    return this.decodeRecord(stored, schema, decodingOptions);
  }

  private decodingContext(
    schema: CollectionDefinition | undefined,
    limits: Readonly<ResourceLimits> = resourceLimits(),
    options: ForeignKeyPreparationOptions = {},
  ) {
    return {
      ...(schema ? { schema } : {}),
      ...(options.reference ? { reference: options.reference } : {}),
      ...(options.authenticatedReference
        ? { authenticatedReference: options.authenticatedReference }
        : {}),
      limits: {
        logicalDocumentBytes: limits.maxDocumentBytes,
        persistedBytes: limits.maxStorageReadBytes,
        structuralBytes: limits.maxDocumentBytes * 16 + limits.maxDocumentDepth * 128,
        structuralDepth: limits.maxDocumentDepth,
      },
    };
  }

  private decodeRecord(
    data: Uint8Array,
    schema: CollectionDefinition | undefined,
    options: ForeignKeyPreparationOptions,
  ): DocumentRecord {
    const limits = options.limits ?? resourceLimits();
    return this.#records.decode(
      data,
      limits.maxDocumentBytes,
      this.decodingContext(schema, limits, options),
      options.resources,
    );
  }
}
