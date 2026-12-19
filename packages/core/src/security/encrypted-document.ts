import {
  serializeDocumentJson,
  type CollectionDefinition,
  type DocumentRecord,
  type FieldDefinition,
} from "../catalog/collection-schema.js";
import { jsonValuesEqual } from "../generation/generated-value.js";
import type { EncryptedField, FieldEncryption } from "./field-encryption.js";

const policies = new WeakMap<CollectionDefinition, readonly [string, FieldDefinition][]>();

export function encryptedFields(schema: CollectionDefinition) {
  let fields = policies.get(schema);
  if (!fields) {
    fields = Object.entries(schema.fields ?? {}).filter(([, field]) => field.encrypted);
    if (Object.isFrozen(schema)) policies.set(schema, fields);
  }
  return fields;
}

export function requireFieldKeys(schema: CollectionDefinition, encryption?: FieldEncryption): void {
  for (const [name, field] of encryptedFields(schema))
    if (!encryption?.hasKey(field.encrypted!.keyId))
      throw new Error(`Missing field encryption key for ${schema.name}.${name}`);
}

export function visibleDocument(
  schema: CollectionDefinition,
  document: DocumentRecord,
): DocumentRecord {
  const fields = encryptedFields(schema);
  if (!fields.length) return document;
  const result = { ...document };
  for (const [name] of fields) delete result[name];
  return result;
}

// Untouched fields contain opaque envelopes. Only supplied values use the logical column type.
export function storedSchema(
  schema: CollectionDefinition,
  input?: DocumentRecord,
): CollectionDefinition {
  const encrypted = encryptedFields(schema);
  if (!encrypted.length) return schema;
  const fields = { ...schema.fields };
  for (const [name, field] of encrypted) {
    if (input && Object.hasOwn(input, name) && input[name] !== undefined) continue;
    fields[name] = { type: "json", required: field.required };
  }
  return { ...schema, fields };
}

export function previousValues(
  encryption: FieldEncryption,
  namespace: string,
  schema: CollectionDefinition,
  recordKey: string,
  previous: DocumentRecord,
  input: DocumentRecord,
): DocumentRecord {
  const result = { ...previous };
  for (const [field] of encryptedFields(schema)) {
    if (
      !Object.hasOwn(previous, field) ||
      !Object.hasOwn(input, field) ||
      input[field] === undefined
    )
      continue;
    const bytes = encryption.decrypt(
      { namespace, collection: schema.name, recordKey, field },
      previous[field] as EncryptedField,
    );
    try {
      result[field] = JSON.parse(bytes.toString("utf8"));
    } finally {
      bytes.fill(0);
    }
  }
  return result;
}

export function encryptDocument(
  encryption: FieldEncryption,
  namespace: string,
  schema: CollectionDefinition,
  recordKey: string,
  document: DocumentRecord,
  maximum: number,
  previous?: DocumentRecord,
  stored?: DocumentRecord,
): DocumentRecord {
  const result = { ...document };
  for (const [field, definition] of encryptedFields(schema)) {
    if (!Object.hasOwn(document, field)) continue;
    if (
      previous &&
      stored &&
      Object.hasOwn(stored, field) &&
      jsonValuesEqual(document[field], previous[field])
    ) {
      result[field] = stored[field];
      continue;
    }
    const bytes = Buffer.from(serializeDocumentJson(document[field], maximum));
    try {
      result[field] = encryption.encrypt(
        { namespace, collection: schema.name, recordKey, field },
        bytes,
        definition.encrypted!.keyId,
      );
    } finally {
      bytes.fill(0);
    }
  }
  return result;
}
