import {
  PrimaryKeyCodec,
  type PrimaryKeyValue,
  type PrimaryKeyType,
} from "../generation/primary-key.js";
import {
  normalizeColumnValue,
  validateGenerationRule,
  type GenerationRule,
} from "../generation/generated-value.js";
import { InvalidForeignKeyDefinitionError } from "../errors/foreign-key.error.js";

export type FieldType = "string" | "number" | "boolean" | "date";
export type IndexOrder = "ASC" | "DESC";
export type IndexScalar = string | number | boolean | Date | null;

export interface FieldDefinition extends GenerationRule {
  readonly unique?: boolean;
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

const NAME = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
export const RECORD_PREFIX = "@duraxis/records/";

export function isValidSchemaName(name: unknown): name is string {
  return typeof name == "string" && NAME.test(name);
}

export function indexFields(index: SecondaryIndexDefinition): readonly IndexFieldDefinition[] {
  if (index.fields != null) return index.fields;
  return index.field == null ? [] : [{ field: index.field, order: "ASC" }];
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

function canonicalRule(rule: FieldDefinition): FieldDefinition {
  const normalized = {
    ...structuredClone(rule),
    required: rule.primary ? true : (rule.required ?? false),
    nullable: rule.nullable ?? false,
  };

  return Object.fromEntries(
    Object.entries(normalized)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => [
        key,
        value && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            )
          : value,
      ]),
  ) as unknown as FieldDefinition;
}

export function normalizeCollection(schema: CollectionDefinition): CollectionDefinition {
  validateCollection(schema);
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

  return {
    name: schema.name,
    ...(fields == null ? {} : { fields }),
    allowAdditionalFields: schema.allowAdditionalFields ?? true,
    indexes,
    ...(foreignKeys.length == 0 ? {} : { foreignKeys }),
  };
}

export function validateCollection(schema: CollectionDefinition): void {
  if (!schema || !isValidSchemaName(schema.name) || !Array.isArray(schema.indexes))
    throw new Error("Invalid collection definition");

  if (schema.allowAdditionalFields != null && typeof schema.allowAdditionalFields != "boolean")
    throw new Error("Invalid additional-field policy");

  const fields = schema.fields;
  if (fields != null) {
    if (typeof fields != "object" || Array.isArray(fields)) throw new Error("Invalid field map");

    for (const [name, field] of Object.entries(fields)) {
      if (!isValidSchemaName(name) || !field || typeof field != "object")
        throw new Error(`Invalid field definition: ${name}`);

      if (!["string", "number", "boolean", "date"].includes(field.type))
        throw new Error(`Invalid field type: ${name}`);

      validateGenerationRule(field);

      if (field.unique !== undefined && typeof field.unique !== "boolean")
        throw new Error("Invalid unique rule");

      if (field.required != null && typeof field.required != "boolean")
        throw new Error(`Invalid required rule: ${name}`);

      if (field.nullable != null && typeof field.nullable != "boolean")
        throw new Error(`Invalid nullable rule: ${name}`);
    }
  }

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

    if (!definition)
      throw new InvalidForeignKeyDefinitionError(`Unknown foreign key field: ${foreignKey.field}`);

    if (definition.type === "boolean")
      throw new InvalidForeignKeyDefinitionError("Foreign keys cannot use boolean fields");

    if (foreignKey.onDelete == "SET_NULL" && !definition.nullable)
      throw new InvalidForeignKeyDefinitionError(
        `SET_NULL foreign key ${foreignKey.name} must be nullable`,
      );
  }
}

function normalizeFieldValue(name: string, definition: FieldDefinition, value: unknown): unknown {
  try {
    return normalizeColumnValue(definition, value);
  } catch (cause) {
    throw new TypeError(
      `Invalid column ${name}: ${cause instanceof Error ? cause.message : "invalid value"}`,
    );
  }
}

export function validateDocument(
  schema: CollectionDefinition,
  document: DocumentRecord,
): DocumentRecord {
  validateCollection(schema);
  if (!document || typeof document != "object" || Array.isArray(document))
    throw new Error("Document must be an object");

  const result: DocumentRecord = Object.create(null);

  const fields = schema.fields;

  for (const [name, value] of Object.entries(document)) {
    const definition = fieldDefinition(schema, name);

    if (definition) result[name] = normalizeFieldValue(name, definition, value);
    else {
      if (fields && schema.allowAdditionalFields === false)
        throw new Error(`Unknown document field: ${name}`);

      result[name] = value;
    }
  }

  if (fields)
    for (const [name, definition] of Object.entries(fields))
      if (!definition.primary && (definition.required ?? false) && !Object.hasOwn(result, name))
        throw new Error(`Missing required field: ${name}`);

  const serialized = JSON.stringify(result);
  if (typeof serialized != "string") throw new Error("Document is not serializable");

  const parsed: unknown = JSON.parse(serialized);
  if (!parsed || typeof parsed != "object" || Array.isArray(parsed))
    throw new Error("Invalid document");

  return parsed as DocumentRecord;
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

export function encodeDocument(document: DocumentRecord): Uint8Array {
  if (!document || typeof document != "object" || Array.isArray(document))
    throw new Error("Document must be an object");

  const serialized = JSON.stringify(document);
  if (typeof serialized != "string") throw new Error("Document is not serializable");

  const result: unknown = JSON.parse(serialized);

  if (!result || typeof result != "object" || Array.isArray(result))
    throw new Error("Invalid document");

  return new TextEncoder().encode(serialized);
}

export function decodeDocument(bytes: Uint8Array): DocumentRecord {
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
