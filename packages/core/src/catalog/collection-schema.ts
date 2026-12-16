import { types } from "node:util";
import { isSegmentedRecord, decodeSegmentedRecord } from "./segmented-record.js";
import { serializeJson } from "../resources/json-serialization.js";
import {
  DEFAULT_RESOURCE_LIMITS,
  ResourceExhaustedError,
  estimateBytes,
  type ResourceLimits,
} from "../resources/resource-manager.js";
import {
  PrimaryKeyCodec,
  type PrimaryKeyValue,
  type PrimaryKeyType,
} from "../generation/primary-key.js";
import {
  normalizeColumnValue,
  validateJsonValue,
  inspectJsonValue,
  snapshotDocumentInput,
  cloneJsonValue,
  rememberGenerationRule,
  validateGenerationRule,
  type GenerationRule,
} from "../generation/generated-value.js";
import { InvalidForeignKeyDefinitionError } from "../errors/foreign-key.error.js";

export type FieldType = "string" | "number" | "boolean" | "date" | "json";
export type IndexOrder = "ASC" | "DESC";
export type IndexScalar = string | number | boolean | Date | null;

/** @experimental Schema metadata only. Runtime encryption is not available yet. */
export interface FieldEncryptionOptions {
  readonly mode: "randomized";
  readonly keyId?: string;
}

/** @experimental Identifies the format and resolved key of an encrypted value. */
export interface EncryptedValueMetadata {
  /** Version of the encrypted value format, independent of the schema version. */
  readonly version: number;
  /** Key used at write time, even when the field uses the default key. */
  readonly keyId: string;
}

export interface FieldDefinition extends GenerationRule {
  readonly unique?: boolean;
  /** @experimental */
  readonly encrypted?: FieldEncryptionOptions;
}

export function assertRuntimeSchemaSupported(schema: CollectionDefinition): void {
  for (const [name, field] of Object.entries(schema.fields ?? {}))
    if (field.encrypted !== undefined)
      throw new Error(`Field encryption is experimental and cannot be enabled yet: ${name}`);
}

export function primaryColumn(schema: CollectionDefinition): [string, FieldDefinition] {
  const columns = Object.entries(schema.fields ?? {}).filter(([, field]) => field.primary);
  if (columns.length !== 1) throw new Error("Exactly one primary column is required");
  return columns[0]!;
}

export function primaryType(schema: CollectionDefinition): PrimaryKeyType {
  return primaryColumn(schema)[1].type as PrimaryKeyType;
}

export function keyType(value: PrimaryKeyValue): PrimaryKeyType {
  return value instanceof Date ? "date" : typeof value === "number" ? "number" : "string";
}

export interface IndexFieldDefinition {
  readonly field: string;
  readonly order: IndexOrder;
}

export interface SecondaryIndexDefinition {
  readonly name: string;
  readonly unique: boolean;
  readonly fields?: readonly IndexFieldDefinition[];
  readonly field?: string;
}

export type ReferentialAction = "RESTRICT" | "CASCADE" | "SET_NULL";

export interface ForeignKeyDefinition {
  readonly name: string;
  readonly field: string;
  readonly references: {
    readonly collection: string;
    readonly field: "$id";
  };
  readonly onDelete: ReferentialAction;
}

export interface CollectionDefinition {
  readonly name: string;
  readonly fields?: Readonly<Record<string, FieldDefinition>>;
  readonly allowAdditionalFields?: boolean;
  readonly indexes: readonly SecondaryIndexDefinition[];
  readonly foreignKeys?: readonly ForeignKeyDefinition[];
}

export type DocumentRecord = Record<string, unknown>;

const SCHEMA_LIMITS: Readonly<ResourceLimits> = {
  ...DEFAULT_RESOURCE_LIMITS,
  maxDocumentBytes: Number.MAX_SAFE_INTEGER,
  maxTransactionWorkingBytes: Number.MAX_SAFE_INTEGER,
  maxDocumentDepth: Number.MAX_SAFE_INTEGER - 4,
};

const normalizedSchemas = new WeakSet<object>();
const defaultWorkingBytes = new WeakMap<object, number>();
const schemaSignatures = new WeakMap<object, string>();

export function collectionSchemaSignature(
  schema: CollectionDefinition | undefined,
): string | undefined {
  if (!schema) return undefined;
  if (!normalizedSchemas.has(schema)) schema = normalizeCollection(schema);

  let signature = schemaSignatures.get(schema);

  if (signature === undefined) {
    signature = serializeDocumentJson(schema, Number.MAX_SAFE_INTEGER);
    if (normalizedSchemas.has(schema)) schemaSignatures.set(schema, signature);
  }

  return signature;
}

export function collectionDefaultWorkingBytes(schema: CollectionDefinition): number {
  let size = defaultWorkingBytes.get(schema);

  if (size === undefined) {
    size = 0;

    for (const rule of Object.values(schema.fields ?? {}))
      if (rule.default !== undefined)
        size += estimateBytes(rule.default, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);

    if (normalizedSchemas.has(schema)) defaultWorkingBytes.set(schema, size);
  }

  return size;
}

const NAME = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

export const RECORD_PREFIX = "@duraxis/records/";

export function isValidSchemaName(name: unknown): name is string {
  return typeof name == "string" && NAME.test(name);
}

export function validateCollectionList(definitions: readonly CollectionDefinition[]): void {
  if (types.isProxy(definitions) || !Array.isArray(definitions))
    throw new TypeError("Collection definitions must be an array");

  inspectJsonValue(definitions, true);
}

export function indexFields(index: SecondaryIndexDefinition): readonly IndexFieldDefinition[] {
  return index.fields != null
    ? index.fields
    : index.field == null
      ? []
      : [{ field: index.field, order: "ASC" }];
}

export function fieldDefinition(
  schema: CollectionDefinition,
  name: string,
): FieldDefinition | undefined {
  return name === "$id"
    ? primaryColumn(schema)[1]
    : schema.fields && Object.hasOwn(schema.fields, name)
      ? schema.fields[name]
      : undefined;
}

function canonicalDefault(value: unknown): unknown {
  const result = cloneJsonValue(value);

  if (!result || typeof result !== "object") return result;

  const pending: object[] = [result];

  while (pending.length) {
    const item = pending.pop()!;
    const entries = Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

    if (!Array.isArray(item)) {
      for (const [key] of entries) delete (item as Record<string, unknown>)[key];
      for (const [key, child] of entries) (item as Record<string, unknown>)[key] = child;
    }

    for (const [, child] of entries) if (child && typeof child === "object") pending.push(child);
  }

  return result;
}

function canonicalRule(rule: FieldDefinition): FieldDefinition {
  const normalized = {
    ...rule,
    ...(rule.encrypted && {
      encrypted: {
        mode: rule.encrypted.mode,
        ...(rule.encrypted.keyId !== undefined && { keyId: rule.encrypted.keyId }),
      },
    }),
    required: rule.primary ? true : (rule.required ?? false),
    nullable: rule.nullable ?? false,
  };

  return Object.fromEntries(
    Object.entries(normalized)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => [
        key,
        key === "default" ? canonicalDefault(value) : cloneJsonValue(value),
      ]),
  ) as unknown as FieldDefinition;
}

export function normalizeCollection(
  schema: CollectionDefinition,
  limits?: Readonly<ResourceLimits>,
): CollectionDefinition {
  if (normalizedSchemas.has(schema) && limits === undefined) return schema;
  validateCollection(schema, limits);

  const fields = schema.fields
    ? Object.fromEntries(
        Object.entries(schema.fields)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([name, field]) => [name, canonicalRule(field)]),
      )
    : undefined;

  const foreignKeys = [...(schema.foreignKeys ?? [])]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((foreignKey) => ({
      name: foreignKey.name,
      field: foreignKey.field,
      references: {
        collection: foreignKey.references.collection,
        field: "$id" as const,
      },
      onDelete: foreignKey.onDelete,
    }));

  const indexes = schema.indexes.map((index) => ({
    name: index.name,
    unique: index.unique,
    fields: indexFields(index).map((part) => ({ field: part.field, order: part.order })),
  }));

  for (const [name, field] of Object.entries(fields ?? {}))
    if (
      field.unique &&
      !field.primary &&
      !indexes.some(
        (index) => index.unique && index.fields.length === 1 && index.fields[0]!.field === name,
      )
    ) {
      const indexName = `unique_${name}`;

      if (!isValidSchemaName(indexName)) throw new Error("Unique column name is too long");

      if (indexes.some((index) => index.name === indexName))
        throw new Error(`Unique index name collision: ${indexName}`);

      indexes.push({ name: indexName, unique: true, fields: [{ field: name, order: "ASC" }] });
    }

  for (const foreignKey of foreignKeys) {
    if (
      indexes.some(
        (index) => index.fields.length == 1 && index.fields[0]!.field == foreignKey.field,
      )
    )
      continue;

    const name = `fk_${foreignKey.name}`;
    const collision = indexes.find((index) => index.name == name);

    if (collision) throw new Error(`Foreign-key index name collision: ${schema.name}/${name}`);
    indexes.push({
      name,
      unique: false,
      fields: [{ field: foreignKey.field, order: "ASC" }],
    });
  }

  const normalized: CollectionDefinition = {
    name: schema.name,
    ...(fields == null ? {} : { fields }),
    allowAdditionalFields: schema.allowAdditionalFields ?? true,
    indexes,
    ...(foreignKeys.length == 0 ? {} : { foreignKeys }),
  };
  const pending: object[] = [normalized];
  while (pending.length) {
    const item = pending.pop()!;
    for (const child of Object.values(item))
      if (child && typeof child === "object") pending.push(child);
    Object.freeze(item);
  }
  for (const rule of Object.values(normalized.fields ?? {})) rememberGenerationRule(rule);
  normalizedSchemas.add(normalized);
  return normalized;
}

function validateFieldEncryption(name: string, rule: FieldDefinition): void {
  if (rule.encrypted === undefined) return;
  const options = rule.encrypted;
  if (
    !options ||
    typeof options !== "object" ||
    Array.isArray(options) ||
    !("mode" in options) ||
    options.mode !== "randomized" ||
    Object.keys(options).some((key) => key !== "mode" && key !== "keyId") ||
    ("keyId" in options &&
      options.keyId !== undefined &&
      (typeof options.keyId !== "string" || !options.keyId.trim()))
  )
    throw new TypeError(`Invalid field encryption configuration: ${name}`);
  if (rule.primary || rule.unique)
    throw new TypeError(`Encrypted fields cannot be primary or unique: ${name}`);
  if (rule.default !== undefined)
    throw new TypeError(`Encrypted fields cannot declare a default value: ${name}`);
  if (rule.generated !== undefined || rule.onUpdate !== undefined)
    throw new TypeError(`Encrypted fields cannot use generated or onUpdate: ${name}`);
}

export function validateCollection(
  schema: CollectionDefinition,
  limits: Readonly<ResourceLimits> = SCHEMA_LIMITS,
): void {
  if (normalizedSchemas.has(schema) && limits === SCHEMA_LIMITS) return;
  estimateBytes(schema, limits.maxTransactionWorkingBytes, limits.maxDocumentDepth + 4, (item) => {
    if (item !== undefined) inspectJsonValue(item, true);
  });
  if (!schema || !isValidSchemaName(schema.name) || !Array.isArray(schema.indexes))
    throw new Error("Invalid collection definition");

  if (schema.allowAdditionalFields != null && typeof schema.allowAdditionalFields != "boolean")
    throw new Error("Invalid additional-field policy");

  const fields = schema.fields;
  if (fields != null) {
    if (typeof fields != "object" || Array.isArray(fields)) throw new Error("Invalid field map");

    for (const [name, field] of Object.entries(fields)) {
      if (
        !isValidSchemaName(name) ||
        ["constructor", "prototype", "toJSON"].includes(name) ||
        !field ||
        typeof field != "object"
      )
        throw new Error(`Invalid field definition: ${name}`);

      if (!["string", "number", "boolean", "date", "json"].includes(field.type))
        throw new Error(`Invalid field type: ${name}`);

      validateGenerationRule(field, limits);
      validateFieldEncryption(name, field);
      if (field.type === "json" && field.default !== undefined)
        estimateBytes(
          field.default,
          limits.maxTransactionWorkingBytes,
          limits.maxDocumentDepth - 1,
        );

      if (field.unique !== undefined && typeof field.unique !== "boolean")
        throw new Error("Invalid unique rule");

      if (field.required != null && typeof field.required != "boolean")
        throw new Error(`Invalid required rule: ${name}`);

      if (field.nullable != null && typeof field.nullable != "boolean")
        throw new Error(`Invalid nullable rule: ${name}`);
    }
  }

  const defaults: DocumentRecord = Object.create(null);
  for (const [name, field] of Object.entries(fields ?? {})) {
    if (field.primary) continue;
    if (field.generated === "uuid" || field.generated === "uuidv7")
      defaults[name] = "00000000-0000-4000-8000-000000000000";
    else if (field.default !== undefined) {
      const value = field.default;
      defaults[name] =
        field.type !== "json" && value && typeof value === "object"
          ? (value as { kind: string }).kind === "now"
            ? "0000-01-01T00:00:00.000Z"
            : "00000000-0000-4000-8000-000000000000"
          : value;
    }
  }
  serializeDocumentJson(defaults, limits.maxDocumentBytes);
  primaryColumn(schema);
  const names = new Set<string>();

  for (const index of schema.indexes) {
    if (!index || !isValidSchemaName(index.name) || typeof index.unique != "boolean")
      throw new Error("Invalid index definition");

    if (names.has(index.name)) throw new Error(`Duplicate index: ${index.name}`);

    names.add(index.name);

    if (index.field != null && index.fields != null)
      throw new Error(`Index ${index.name} must use field or fields, not both`);

    const parts = indexFields(index);

    if (parts.length == 0) throw new Error(`Index ${index.name} has no fields`);
    if (parts.length > 16) throw new Error(`Index ${index.name} has too many fields`);

    const indexed = new Set<string>();

    for (const part of parts) {
      if (!part || !isValidSchemaName(part.field) || !["ASC", "DESC"].includes(part.order))
        throw new Error(`Invalid index field in ${index.name}`);

      if (indexed.has(part.field)) throw new Error(`Duplicate field in index ${index.name}`);

      indexed.add(part.field);
      if (fields?.[part.field]?.encrypted)
        throw new Error(`Encrypted fields cannot be indexed: ${part.field}`);

      if (fields?.[part.field]?.type === "json") throw new Error("JSON columns cannot be indexed");

      if (fields && schema.allowAdditionalFields !== true && !Object.hasOwn(fields, part.field))
        throw new Error(`Unknown indexed field: ${part.field}`);
    }
  }

  if (schema.foreignKeys != null && !Array.isArray(schema.foreignKeys))
    throw new InvalidForeignKeyDefinitionError("Foreign keys must be an array");

  const foreignKeyNames = new Set<string>();
  const foreignKeyFields = new Set<string>();

  for (const foreignKey of schema.foreignKeys ?? []) {
    if (
      !foreignKey ||
      !isValidSchemaName(foreignKey.name) ||
      foreignKey.name.length > 61 ||
      !isValidSchemaName(foreignKey.field) ||
      !foreignKey.references ||
      !isValidSchemaName(foreignKey.references.collection) ||
      foreignKey.references.field != "$id" ||
      !["RESTRICT", "CASCADE", "SET_NULL"].includes(foreignKey.onDelete)
    )
      throw new InvalidForeignKeyDefinitionError(
        `Invalid foreign key definition: ${foreignKey?.name ?? "unknown"}`,
      );

    if (foreignKeyNames.has(foreignKey.name))
      throw new InvalidForeignKeyDefinitionError(`Duplicate foreign key: ${foreignKey.name}`);

    if (foreignKeyFields.has(foreignKey.field))
      throw new InvalidForeignKeyDefinitionError(
        `Duplicate foreign key field: ${foreignKey.field}`,
      );

    foreignKeyNames.add(foreignKey.name);
    foreignKeyFields.add(foreignKey.field);

    const definition = fields?.[foreignKey.field];
    if (definition?.encrypted)
      throw new InvalidForeignKeyDefinitionError(
        `Encrypted fields cannot be foreign keys: ${foreignKey.field}`,
      );

    if (!definition)
      throw new InvalidForeignKeyDefinitionError(`Unknown foreign key field: ${foreignKey.field}`);

    if (definition.type === "boolean" || definition.type === "json")
      throw new InvalidForeignKeyDefinitionError(
        "Foreign keys require string, number, or date fields",
      );

    if (foreignKey.onDelete == "SET_NULL" && !definition.nullable)
      throw new InvalidForeignKeyDefinitionError(
        `SET_NULL foreign key ${foreignKey.name} must be nullable`,
      );
  }
}

function normalizeFieldValue(
  name: string,
  definition: FieldDefinition,
  value: unknown,
  limits: Readonly<ResourceLimits>,
): unknown {
  try {
    return normalizeColumnValue(definition, value, limits);
  } catch (cause) {
    if (cause instanceof ResourceExhaustedError) throw cause;
    throw new TypeError(
      `Invalid column ${name}: ${cause instanceof Error ? cause.message : "invalid value"}`,
    );
  }
}

export function validateDocument(
  schema: CollectionDefinition,
  document: DocumentRecord,
  limits: Readonly<ResourceLimits> = DEFAULT_RESOURCE_LIMITS,
): DocumentRecord {
  return normalizeOwnedDocument(schema, snapshotDocumentInput(document, limits), limits, true);
}

// Internal counterpart for values already owned by the transaction. Every
// field still receives Core schema and structural validation.
export function normalizeOwnedDocument(
  schema: CollectionDefinition,
  document: DocumentRecord,
  limits: Readonly<ResourceLimits>,
  jsonValidated = false,
): DocumentRecord {
  if (!normalizedSchemas.has(schema)) schema = normalizeCollection(schema, limits);
  inspectJsonValue(document);
  if (!document || typeof document != "object" || Array.isArray(document))
    throw new Error("Document must be an object");

  const result: DocumentRecord = {};

  const fields = schema.fields;

  for (const [name, value] of Object.entries(document)) {
    const definition = fieldDefinition(schema, name);

    if (definition && value === undefined) continue;

    if (definition)
      result[name] =
        jsonValidated && definition.type === "json" && value !== null && !types.isDate(value)
          ? value
          : normalizeFieldValue(name, definition, value, limits);
    else {
      if (fields && schema.allowAdditionalFields === false)
        throw new Error(`Unknown document field: ${name}`);

      if (!jsonValidated || value === undefined || types.isDate(value))
        validateJsonValue(value, limits);

      result[name] = value;
    }
  }

  if (fields)
    for (const [name, definition] of Object.entries(fields))
      if (!definition.primary && (definition.required ?? false) && !Object.hasOwn(result, name))
        throw new Error(`Missing required field: ${name}`);

  return result;
}

export function recordKey(collection: string, id: PrimaryKeyValue): string {
  if (!isValidSchemaName(collection)) throw new Error("Invalid collection name");
  const key = `${RECORD_PREFIX}${collection}/${PrimaryKeyCodec.encode(keyType(id), id)}`;

  if (Buffer.byteLength(key) > 1024) throw new Error("Record key exceeds key limit");
  return key;
}

export function parseRecordKey(key: string): { collection: string; id: PrimaryKeyValue } | null {
  if (!key.startsWith(RECORD_PREFIX)) return null;

  const tail = key.slice(RECORD_PREFIX.length),
    slash = tail.indexOf("/");

  if (slash < 1) throw new Error("Invalid record key");

  const collection = tail.slice(0, slash),
    encoded = tail.slice(slash + 1);

  const type =
    encoded[0] === "s"
      ? "string"
      : encoded[0] === "n"
        ? "number"
        : encoded[0] === "d"
          ? "date"
          : undefined;

  if (!type) throw new Error("Unsupported record identifier format");

  const id = PrimaryKeyCodec.decode(type, encoded);
  if (recordKey(collection, id) !== key) throw new Error("Noncanonical record key");

  return { collection, id };
}

export function indexId(collection: string, index: string): string {
  if (!isValidSchemaName(collection) || !isValidSchemaName(index))
    throw new Error("Invalid index identifier");
  return `${collection}/${index}`;
}

export function encodeDocument(
  document: DocumentRecord,
  limits: Readonly<ResourceLimits> = DEFAULT_RESOURCE_LIMITS,
): Uint8Array {
  const encoding = measureDocumentEncoding(document, limits);
  return encodeOwnedDocument(document, limits, encoding);
}

export function encodeOwnedDocument(
  document: DocumentRecord,
  limits: Readonly<ResourceLimits>,
  encoding?: { bytes: number; depth: number },
): Uint8Array {
  if (!document || typeof document != "object" || Array.isArray(document))
    throw new Error("Document must be an object");

  encoding ??= measureDocumentEncoding(document, limits);

  const serialized =
    encoding.depth <= 128 && encoding.bytes * 3 <= limits.maxDocumentBytes
      ? JSON.stringify(document)
      : serializeDocumentJson(document, limits.maxDocumentBytes);

  if (typeof serialized != "string") throw new Error("Document is not serializable");

  if (Buffer.byteLength(serialized) > limits.maxDocumentBytes)
    throw new ResourceExhaustedError("documentBytes", limits.maxDocumentBytes);

  return new TextEncoder().encode(serialized);
}

export function measureDocumentEncoding(
  document: DocumentRecord,
  limits: Readonly<ResourceLimits>,
): { bytes: number; depth: number } {
  let depth = 0;

  const bytes = estimateBytes(
    document,
    limits.maxTransactionWorkingBytes,
    limits.maxDocumentDepth,
    (item, level) => {
      inspectJsonValue(item);
      depth = Math.max(depth, level);
    },
  );

  return { bytes, depth };
}

export function decodeDocument(bytes: Uint8Array, maxBytes = Infinity): DocumentRecord {
  if (isSegmentedRecord(bytes)) return decodeSegmentedRecord(bytes, maxBytes);
  if (bytes.byteLength > maxBytes) throw new ResourceExhaustedError("documentBytes", maxBytes);
  const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));

  if (!parsed || typeof parsed != "object" || Array.isArray(parsed))
    throw new Error("Invalid stored document");

  return parsed as DocumentRecord;
}

export function indexedValue(
  document: DocumentRecord,
  field: string,
  definition?: FieldDefinition,
  id?: PrimaryKeyValue,
): IndexScalar | undefined {
  if (definition?.primary && id !== undefined) return id;

  if (!Object.hasOwn(document, field)) return undefined;

  const value = document[field];

  if (value === null) return null;

  if (definition?.type == "date") {
    const date = value instanceof Date ? value : typeof value == "string" ? new Date(value) : null;

    if (!date || !Number.isFinite(date.getTime()))
      throw new Error(`Invalid date value for field ${field}`);

    return date;
  }

  if (typeof value == "string" || typeof value == "boolean") return value;
  if (typeof value == "number" && Number.isFinite(value)) return Object.is(value, -0) ? 0 : value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;

  throw new Error(`Unsupported indexed value for field ${field}`);
}

export function serializeDocumentJson(
  value: unknown,
  maximum: number,
  shallowMetadata = false,
): string {
  if (shallowMetadata && isShallowJson(value)) {
    const encoded = JSON.stringify(value);
    if (Buffer.byteLength(encoded) > maximum)
      throw new ResourceExhaustedError("documentBytes", maximum);
    return encoded;
  }
  return serializeJson(value, maximum, () => {
    throw new ResourceExhaustedError("documentBytes", maximum);
  });
}

// Metadata alone opts into native encoding. This bounded iterative preflight
// proves the recursion depth and excludes observable object hooks first.
function isShallowJson(value: unknown): boolean {
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  let nodes = 0;
  while (pending.length) {
    const { value: item, depth } = pending.pop()!;
    if (++nodes > 1024 || depth > 32) return false;
    if (item === null || typeof item === "string" || typeof item === "boolean") continue;
    if (typeof item === "number") {
      if (!Number.isFinite(item)) return false;
      continue;
    }
    if (!item || typeof item !== "object" || types.isProxy(item)) return false;
    const array = Array.isArray(item),
      prototype = Object.getPrototypeOf(item);
    if (
      prototype !== (array ? Array.prototype : Object.prototype) &&
      !(!array && prototype === null)
    )
      return false;
    for (let ancestor = prototype; ancestor; ancestor = Object.getPrototypeOf(ancestor))
      if (types.isProxy(ancestor)) return false;
    if ("toJSON" in item) return false;
    const keys = Reflect.ownKeys(item);
    if (keys.length + nodes + pending.length > 1024) return false;
    let elements = 0;
    for (const key of keys) {
      if (array && key === "length") continue;
      if (typeof key !== "string") return false;
      const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
      if (!("value" in descriptor) || !descriptor.enumerable) return false;
      if (array && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length)) return false;
      elements++;
      pending.push({ value: descriptor.value, depth: depth + 1 });
    }
    if (array && elements !== item.length) return false;
  }
  return true;
}
