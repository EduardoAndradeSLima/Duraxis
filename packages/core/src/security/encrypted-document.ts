import {
  serializeDocumentJson,
  type CollectionDefinition,
  type DocumentRecord,
  type FieldDefinition,
} from "../catalog/collection-schema-model.js";
import { jsonValuesEqual } from "../generation/generated-value.js";
import type { EncryptedField, FieldEncryption } from "./field-encryption.js";
import {
  estimateBytes,
  type ResourceScope,
  type ResourceReservation,
} from "../resources/resource-manager.js";

// One reservation per write or output row. Only the current field needs scratch space.
export class FieldMemory {
  private readonly reservation: ResourceReservation;
  private retained = 0;

  public constructor(
    scope: ResourceScope,
    private readonly depth: number,
  ) {
    this.reservation = scope.reserve({});
  }

  public prepare(bytes: number): void {
    this.reservation.resize({ workingBytes: this.retained + bytes });
  }

  public prepareJson(value: unknown): void {
    // Escaping can expand a UTF-16 code unit to six characters.
    this.prepare(estimateBytes(value, Number.MAX_SAFE_INTEGER, this.depth) * 6);
  }

  public retain(value: unknown): void {
    this.retained += estimateBytes(value, Number.MAX_SAFE_INTEGER, this.depth);
    this.prepare(0);
  }

  public release(): void {
    this.reservation.release();
  }
}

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
  retain?: ReadonlySet<string>,
): DocumentRecord {
  const fields = encryptedFields(schema);
  if (!fields.length) return document;
  const result = { ...document };
  for (const [name] of fields) if (!retain?.has(name)) delete result[name];
  return result;
}

const storedSchemas = new WeakMap<CollectionDefinition, CollectionDefinition>();

// Untouched fields contain opaque envelopes. Only supplied values use the logical column type.
export function storedSchema(
  schema: CollectionDefinition,
  input?: DocumentRecord,
): CollectionDefinition {
  const encrypted = encryptedFields(schema);
  if (!encrypted.length) return schema;
  const cached = !input && storedSchemas.get(schema);
  if (cached) return cached;
  const fields = { ...schema.fields };
  for (const [name, field] of encrypted) {
    if (input && Object.hasOwn(input, name) && input[name] !== undefined) continue;
    fields[name] = { type: "json", required: field.required };
  }
  const result = { ...schema, fields };
  if (!input && Object.isFrozen(schema)) storedSchemas.set(schema, result);
  return result;
}

// Each opening delimiter or comma can introduce one child. Allow 64 bytes
// for its value, 32 for its property and up to 10 UTF-16 array index digits.
function parsedJsonBudget(json: string): number {
  let bytes = 64 + json.length * 2;
  if (json[0] !== "[" && json[0] !== "{") return bytes;
  let quoted = false;
  for (let i = 0; i < json.length; i++) {
    const char = json[i];
    if (quoted && char === "\\") i++;
    else if (char === '"') quoted = !quoted;
    else if (!quoted && (char === "[" || char === "{" || char === ",")) bytes += 116;
  }
  return bytes;
}

function openField(
  encryption: FieldEncryption,
  memory: FieldMemory,
  location: Parameters<FieldEncryption["decrypt"]>[0],
  envelope: EncryptedField,
): Buffer {
  // Include base64 verification, decoded bytes, plaintext and UTF-16 JSON text.
  const encoded = estimateBytes(envelope, Number.MAX_SAFE_INTEGER, 2);
  memory.prepare(encoded * 4 + encryption.associatedDataBudget(location, envelope?.keyId));
  return encryption.decrypt(location, envelope);
}

// The document belongs to this batch. Rewrap the authenticated bytes without
// materializing a plaintext JSON string or invoking application field generators.
export function rotateFieldKey(
  encryption: FieldEncryption,
  memory: FieldMemory,
  schema: CollectionDefinition,
  recordKey: string,
  document: DocumentRecord,
  keyId: string,
): number {
  let rotated = 0;
  for (const [field, definition] of encryptedFields(schema)) {
    if (!Object.hasOwn(document, field)) continue;
    const envelope = document[field] as EncryptedField;
    const location = { namespace: encryption.namespace, collection: schema.name, recordKey, field };
    const bytes = openField(encryption, memory, location, envelope);
    try {
      if (definition.encrypted!.keyId !== undefined || envelope.keyId !== keyId) continue;
      memory.prepare(
        bytes.length * 3 +
          Math.ceil(bytes.length / 3) * 8 +
          encryption.associatedDataBudget(location),
      );
      document[field] = encryption.encrypt(location, bytes);
      memory.retain(document[field]);
      rotated++;
    } finally {
      bytes.fill(0);
    }
  }
  return rotated;
}

export function countFieldKeyReferences(
  encryption: FieldEncryption,
  memory: FieldMemory,
  schema: CollectionDefinition,
  recordKey: string,
  document: DocumentRecord,
  keyId: string,
): { defaultFields: number; explicitFields: number } {
  let defaultFields = 0;
  let explicitFields = 0;
  for (const [field, definition] of encryptedFields(schema)) {
    if (!Object.hasOwn(document, field)) continue;
    const envelope = document[field] as EncryptedField;
    const location = { namespace: encryption.namespace, collection: schema.name, recordKey, field };
    // Authenticate even nonmatches before trusting the stored key ID.
    openField(encryption, memory, location, envelope).fill(0);
    if (envelope.keyId !== keyId) continue;
    if (definition.encrypted!.keyId === undefined) defaultFields++;
    else explicitFields++;
  }
  return { defaultFields, explicitFields };
}

export function decryptField(
  encryption: FieldEncryption,
  memory: FieldMemory,
  namespace: string,
  collection: string,
  recordKey: string,
  field: string,
  value: unknown,
): unknown {
  const location = { namespace, collection, recordKey, field };
  const bytes = openField(encryption, memory, location, value as EncryptedField);
  let result: unknown;
  try {
    const json = bytes.toString("utf8");
    memory.prepare(bytes.length + json.length * 2 + parsedJsonBudget(json));
    result = JSON.parse(json);
  } finally {
    bytes.fill(0);
  }
  memory.retain(result);
  return result;
}

export function previousValues(
  encryption: FieldEncryption,
  memory: FieldMemory,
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
    result[field] = decryptField(
      encryption,
      memory,
      namespace,
      schema.name,
      recordKey,
      field,
      previous[field],
    );
  }
  return result;
}

export function encryptDocument(
  encryption: FieldEncryption,
  memory: FieldMemory,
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
    memory.prepareJson(document[field]);
    const json = serializeDocumentJson(document[field], maximum);
    const length = Buffer.byteLength(json);
    // JSON string, plaintext, cipher output and concatenation, and base64url text.
    const location = { namespace, collection: schema.name, recordKey, field };
    const keyId = definition.encrypted!.keyId;
    memory.prepare(
      json.length * 2 +
        length * 3 +
        Math.ceil(length / 3) * 8 +
        encryption.associatedDataBudget(location, keyId),
    );
    const bytes = Buffer.from(json);
    try {
      result[field] = encryption.encrypt(location, bytes, keyId);
    } finally {
      bytes.fill(0);
    }
    memory.retain(result[field]);
  }
  return result;
}
