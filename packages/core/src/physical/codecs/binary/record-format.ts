import type { DocumentRecord } from "../../../catalog/collection-schema-model.js";
import type { RecordProjectionRead, RecordFieldRange } from "../../contracts/physical-codec.js";
import {
  BinaryReader,
  BinaryWriter,
  authenticate,
  bounded,
  digest,
  MAX_BINARY_ITEMS,
  varintSize,
  encodedTextSize,
  writeText,
  decodeText,
} from "./binary-format.js";
import {
  type EntityLayout,
  type LayoutField,
  LayoutSnapshot,
  layoutField,
  layoutIdentity,
} from "./layout-format.js";
import {
  decodeValue,
  decodeValueDetails,
  encodeValue,
  encodedValueSize,
  encodeValueInto,
  logicalStringBytes,
  logicalValueBytes,
  type ValueDecodeBudget,
} from "./value-format.js";

const HEADER_BYTES = 52,
  MAX_METADATA_BYTES = 256 * 1024;
export interface BinaryRecordReference {
  readonly layout: string;
  readonly recordBytes: number;
  readonly metadataBytes: number;
  readonly metadataDigest?: string;
  readonly recordDigest: string;
}
interface Entry {
  offset: number;
  length: number;
  field?: number;
}
interface Group {
  offset: number;
  length: number;
  entries: readonly Entry[];
  digest?: Uint8Array;
}
interface Directory {
  layout: EntityLayout;
  logicalBytes: number;
  states: readonly number[];
  entries: readonly Entry[];
  groups: readonly Group[];
}

function fromDigest(value: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(value)) throw new Error("Invalid APSE trusted digest");
  return Buffer.from(value, "hex");
}

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function width(field: LayoutField): number {
  return field.type === "number" ? 8 : field.type === "boolean" ? 1 : 0;
}

function decodeField(field: LayoutField, bytes: Uint8Array, budget?: ValueDecodeBudget): unknown {
  if (budget && width(field)) bounded(--budget.remaining, MAX_BINARY_ITEMS);

  const reader = new BinaryReader(bytes);

  if (field.type === "number") {
    const value = reader.f64();

    reader.end();

    return value;
  }

  if (field.type === "boolean") {
    const value = reader.u8();

    reader.end();

    if (value > 1) throw new Error("Invalid APSE boolean");

    return value === 1;
  }

  if (field.type === "string" || field.type === "date") {
    if (budget) bounded(--budget.remaining, MAX_BINARY_ITEMS);
    return decodeText(bytes);
  }

  const value = decodeValue(bytes, budget);

  return value;
}

function groupsFor(layout: EntityLayout, entries: readonly Entry[]): Group[] {
  if (!layout.groupFields) return [];

  const sorted = entries.filter((entry) => entry.length > 0).sort((a, b) => a.offset - b.offset);
  const groups: Group[] = [];

  for (let i = 0; i < sorted.length; i += layout.groupFields) {
    const chunk = sorted.slice(i, i + layout.groupFields),
      first = chunk[0]!,
      last = chunk.at(-1)!;

    groups.push({
      offset: first.offset,
      length: last.offset + last.length - first.offset,
      entries: chunk,
    });
  }

  return groups;
}

export function encodeBinaryRecord(
  layout: EntityLayout,
  document: DocumentRecord,
): { readonly bytes: Uint8Array; readonly reference: BinaryRecordReference } {
  const logicalBytes = logicalValueBytes(document);

  if (!document || Array.isArray(document) || typeof document !== "object")
    throw new Error("Invalid APSE document");

  const known = new Set(layout.fields.map((field) => field.name)),
    extras: DocumentRecord = {};

  bounded(Object.keys(document).length, 4096);

  for (const name of Object.keys(document))
    if (!known.has(name)) {
      if (!layout.allowAdditionalFields) throw new Error("APSE additional field is not allowed");
      Object.defineProperty(extras, name, { value: document[name], enumerable: true });
    }

  const states = layout.fields.map((field) =>
    !Object.hasOwn(document, field.name) ? 0 : document[field.name] === null ? 1 : 2,
  );

  const payloadLengths = layout.fields.map((field, i) => {
    if (states[i] === 1 && !field.nullable) throw new Error("APSE nonnullable field");
    if (states[i] !== 2) return undefined;

    if (width(field)) {
      if (typeof document[field.name] !== field.type) throw new Error("APSE field type mismatch");
      return undefined;
    }
    const value = document[field.name];
    if (field.type === "string" || field.type === "date") {
      if (typeof value !== "string") throw new Error("APSE requires normalized string/date fields");
      return encodedTextSize(value);
    }
    return encodedValueSize(value);
  });

  const additionalLength = Object.keys(extras).length ? encodedValueSize(extras) : undefined;

  let lengthsBytes = additionalLength ? varintSize(additionalLength) : 0;
  let payloadBytes = layout.fixedBytes;

  const relative: Entry[] = layout.fields.map((field, i) => {
    const length = states[i] === 2 ? width(field) || payloadLengths[i]! : 0;

    if (width(field)) return { offset: field.fixedOffset!, length, field: i };

    const offset = payloadBytes;

    if (length) {
      lengthsBytes += varintSize(length);
      payloadBytes = bounded(payloadBytes + length);
    }

    return { offset, length, field: i };
  });

  if (additionalLength) {
    relative.push({ offset: payloadBytes, length: additionalLength });
    payloadBytes = bounded(payloadBytes + additionalLength);
  }

  const groups = groupsFor(layout, relative);
  const metadataBytes = bounded(
    HEADER_BYTES + Math.ceil(states.length / 4) + lengthsBytes + groups.length * 32,
    MAX_METADATA_BYTES,
  );

  const recordBytes = bounded(metadataBytes + payloadBytes),
    identity = layoutIdentity(layout);

  const bytes = new Uint8Array(recordBytes);
  const view = new DataView(bytes.buffer);

  for (const entry of relative) {
    if (entry.field !== undefined && entry.length && width(layout.fields[entry.field]!)) {
      const field = layout.fields[entry.field]!,
        value = document[field.name];

      if (field.type === "number")
        view.setFloat64(metadataBytes + entry.offset, value as number, true);
      else bytes[metadataBytes + entry.offset] = Number(value);

      continue;
    }

    const targetOffset = metadataBytes + entry.offset;
    if (entry.field === undefined) {
      if (additionalLength) encodeValueInto(extras, bytes, targetOffset, additionalLength);
    } else if (entry.length) {
      const field = layout.fields[entry.field]!,
        value = document[field.name];
      if (field.type === "string" || field.type === "date")
        writeText(value as string, bytes, targetOffset);
      else encodeValueInto(value, bytes, targetOffset, payloadLengths[entry.field]);
    }
  }

  const metadata = new BinaryWriter(metadataBytes);

  metadata.bytes(Buffer.from("DBF1"));
  metadata.u16(1);
  metadata.u16(Number(Boolean(additionalLength)));
  metadata.u32(recordBytes);
  metadata.u32(metadataBytes);
  metadata.bytes(fromDigest(identity));
  metadata.u32(logicalBytes);

  for (let i = 0; i < states.length; i += 4) {
    let byte = 0;

    for (let j = 0; j < 4; j++) byte |= (states[i + j] ?? 0) << (j * 2);

    metadata.u8(byte);
  }

  for (let i = 0; i < layout.fields.length; i++)
    if (!width(layout.fields[i]!) && states[i] === 2) metadata.varint(payloadLengths[i]!);

  if (additionalLength) metadata.varint(additionalLength);

  for (const group of groups)
    metadata.bytes(
      digest(
        bytes.subarray(metadataBytes + group.offset, metadataBytes + group.offset + group.length),
      ),
    );

  bytes.set(metadata.finish());

  return {
    bytes,
    reference: Object.freeze({
      layout: identity,
      recordBytes,
      metadataBytes,
      ...(layout.groupFields
        ? { metadataDigest: hex(digest(bytes.subarray(0, metadataBytes))) }
        : {}),
      recordDigest: hex(digest(bytes)),
    }),
  };
}

function directory(
  bytes: Uint8Array,
  reference: BinaryRecordReference,
  snapshot: LayoutSnapshot,
): Directory {
  bounded(reference.recordBytes);
  bounded(reference.metadataBytes, MAX_METADATA_BYTES);

  if (
    reference.metadataBytes < HEADER_BYTES ||
    reference.metadataBytes > reference.recordBytes ||
    bytes.length !== reference.metadataBytes
  )
    throw new Error("Invalid APSE directory length");

  const layout = snapshot.resolve(reference.layout);

  if (layout.groupFields) {
    if (!reference.metadataDigest) throw new Error("Missing APSE metadata digest");
    authenticate(bytes, fromDigest(reference.metadataDigest));
  } else if (reference.metadataDigest !== undefined)
    throw new Error("Unexpected APSE compact metadata digest");

  const reader = new BinaryReader(bytes, MAX_METADATA_BYTES);

  if (!Buffer.from(reader.bytes(4)).equals(Buffer.from("DBF1")) || reader.u16() !== 1)
    throw new Error("Invalid APSE record identity/version");

  const flags = reader.u16();

  if (
    flags > 1 ||
    (flags && !layout.allowAdditionalFields) ||
    reader.u32() !== reference.recordBytes ||
    reader.u32() !== reference.metadataBytes ||
    hex(reader.bytes(32)) !== reference.layout
  )
    throw new Error("Invalid APSE record header/layout");

  const logicalBytes = bounded(reader.u32());

  if (logicalBytes < 2) throw new Error("Invalid APSE logical document size");

  const states: number[] = [];

  for (let i = 0; i < layout.fields.length; i += 4) {
    const packed = reader.u8();

    for (let j = 0; j < 4; j++) {
      const state = (packed >> (j * 2)) & 3;

      if (i + j >= layout.fields.length) {
        if (state) throw new Error("Invalid APSE bitmap padding");
      } else {
        if (state === 3 || (state === 1 && !layout.fields[i + j]!.nullable))
          throw new Error("Invalid APSE presence state");

        states.push(state);
      }
    }
  }

  let nextVariable = bounded(reference.metadataBytes + layout.fixedBytes);

  const entries: Entry[] = layout.fields.map((field, i) => {
    if (states[i] !== 2)
      return {
        offset: width(field) ? reference.metadataBytes + field.fixedOffset! : nextVariable,
        length: 0,
        field: i,
      };

    if (width(field))
      return {
        offset: reference.metadataBytes + field.fixedOffset!,
        length: width(field),
        field: i,
      };

    const length = reader.varint(reference.recordBytes),
      offset = nextVariable;

    if (!length) throw new Error("Invalid APSE variable field length");

    nextVariable = bounded(nextVariable + length);

    return { offset, length, field: i };
  });

  if (flags) {
    const length = reader.varint(reference.recordBytes);

    if (!length) throw new Error("Invalid APSE additional field length");

    entries.push({ offset: nextVariable, length });
    nextVariable = bounded(nextVariable + length);
  }

  if (nextVariable !== reference.recordBytes) throw new Error("Invalid APSE payload coverage");

  const groups = groupsFor(layout, entries);

  for (const group of groups) group.digest = reader.bytes(32).slice();

  reader.end();

  return { layout, logicalBytes, states, entries, groups };
}

export function decodeBinaryRecord(
  bytes: Uint8Array,
  reference: BinaryRecordReference,
  snapshot: LayoutSnapshot,
): DocumentRecord {
  bounded(bytes.length);
  if (bytes.length !== reference.recordBytes) throw new Error("APSE record length mismatch");

  authenticate(bytes, fromDigest(reference.recordDigest));

  const parsed = directory(bytes.subarray(0, reference.metadataBytes), reference, snapshot),
    document: DocumentRecord = {};

  const budget = { remaining: MAX_BINARY_ITEMS };
  let logicalBytes = 2,
    propertyCount = 0;

  const accountProperty = (name: string, valueBytes: number) => {
    logicalBytes = bounded(
      logicalBytes + (propertyCount++ ? 1 : 0) + logicalStringBytes(name) + 1 + valueBytes,
    );
  };

  for (const group of parsed.groups)
    authenticate(bytes.subarray(group.offset, group.offset + group.length), group.digest!);

  for (let i = 0; i < parsed.layout.fields.length; i++) {
    const field = parsed.layout.fields[i]!,
      entry = parsed.entries[i]!,
      state = parsed.states[i];

    if (state !== 2) {
      if (
        width(field) &&
        bytes.subarray(entry.offset, entry.offset + width(field)).some((byte) => byte !== 0)
      )
        throw new Error("Invalid APSE unused fixed bytes");

      if (state === 0) continue;

      bounded(--budget.remaining, MAX_BINARY_ITEMS);
    }
    let value: unknown, valueBytes: number;

    if (state === 1) {
      value = null;
      valueBytes = 4;
    } else if (field.type === "json") {
      const decoded = decodeValueDetails(
        bytes.subarray(entry.offset, entry.offset + entry.length),
        budget,
      );
      value = decoded.value;
      valueBytes = decoded.logicalBytes;
    } else {
      value = decodeField(field, bytes.subarray(entry.offset, entry.offset + entry.length), budget);
      valueBytes =
        typeof value === "string"
          ? logicalStringBytes(value)
          : typeof value === "number"
            ? String(value).length
            : value
              ? 4
              : 5;
    }

    accountProperty(field.name, valueBytes);
    Object.defineProperty(document, field.name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  const extra = parsed.entries[parsed.layout.fields.length];

  if (extra) {
    const decoded = decodeValueDetails(
      bytes.subarray(extra.offset, extra.offset + extra.length),
      budget,
      true,
    );
    const additional = decoded.value;
    const additionalValueBytes = new Map(
      decoded.entries?.map((entry) => [entry.key, entry.logicalBytes]),
    );

    if (
      !additional ||
      typeof additional !== "object" ||
      Array.isArray(additional) ||
      !Object.keys(additional).length
    )
      throw new Error("Invalid APSE additional fields");

    const known = new Set(parsed.layout.fields.map((field) => field.name));

    for (const [name, value] of Object.entries(additional)) {
      if (known.has(name)) throw new Error("APSE additional field collides with layout");

      const valueBytes = additionalValueBytes.get(name);

      if (valueBytes === undefined) throw new Error("Invalid APSE additional field accounting");

      accountProperty(name, valueBytes);
      Object.defineProperty(document, name, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }

  if (logicalBytes !== parsed.logicalBytes) throw new Error("APSE logical byte size mismatch");

  return document;
}

export function binaryRecordProjection(
  reference: BinaryRecordReference,
  snapshot: LayoutSnapshot,
): RecordProjectionRead | undefined {
  reference = Object.freeze({ ...reference });

  const layout = snapshot.resolve(reference.layout);

  if (!layout.groupFields || layout.allowAdditionalFields) return undefined;

  bounded(reference.recordBytes);
  bounded(reference.metadataBytes, MAX_METADATA_BYTES);

  fromDigest(reference.recordDigest);
  fromDigest(reference.metadataDigest ?? "");

  if (reference.metadataBytes < HEADER_BYTES || reference.metadataBytes > reference.recordBytes)
    throw new Error("Invalid APSE projection reference");

  return {
    range: { offset: 0, length: reference.metadataBytes },
    expectedDigest: reference.metadataDigest!,
    recordBytes: reference.recordBytes,
    workingBytes: () => reference.metadataBytes * 8 + layout.fields.length * 256,
    decodeMetadata(response) {
      if (response.offset !== 0 || response.objectSize !== reference.recordBytes)
        throw new Error("Invalid APSE metadata range response");

      const parsed = directory(response.data, reference, snapshot);

      const fields: RecordFieldRange[] = [],
        inlineFields: { field: string; value: null }[] = [],
        missingFields: string[] = [],
        groupByEntry = new Map<Entry, Group>();

      for (const group of parsed.groups)
        for (const entry of group.entries) groupByEntry.set(entry, group);

      for (let i = 0; i < layout.fields.length; i++) {
        const field = layout.fields[i]!,
          entry = parsed.entries[i]!;

        if (parsed.states[i] === 0) {
          missingFields.push(field.name);
          continue;
        }

        if (parsed.states[i] === 1) {
          inlineFields.push({ field: field.name, value: null });
          continue;
        }

        const group = groupByEntry.get(entry)!;

        fields.push({
          field: field.name,
          offset: group.offset,
          length: group.length,
          digest: hex(group.digest!),
          valueOffset: entry.offset - group.offset,
          valueLength: entry.length,
        });
      }

      return {
        logicalBytes: parsed.logicalBytes,
        recordBytes: reference.recordBytes,
        cacheBytes: reference.metadataBytes * 8 + layout.fields.length * 256,
        fields,
        inlineFields,
        missingFields,
      };
    },
    validateFieldResponse(response, range, version) {
      if (
        !response ||
        !range.length ||
        response.offset !== range.offset ||
        response.data.length !== range.length ||
        response.objectSize !== reference.recordBytes ||
        response.version !== version
      )
        throw new Error("Invalid APSE field range response");

      return response;
    },
    fieldDecoder: {
      kind: "coalesced",
      decodeField(bytes, range) {
        const field = layoutField(layout, range.field);

        if (
          !field ||
          range.length !== bytes.length ||
          range.valueOffset === undefined ||
          range.valueLength === undefined
        )
          throw new Error("Invalid APSE projection field");

        bounded(range.valueOffset, bytes.length);
        bounded(range.valueLength, bytes.length - range.valueOffset);

        authenticate(bytes, fromDigest(range.digest));

        return decodeField(
          field,
          bytes.subarray(range.valueOffset, range.valueOffset + range.valueLength),
        );
      },
      decodeFields(bytes, ranges) {
        if (!ranges.length) return new Map();

        const first = ranges[0]!;

        if (
          bytes.length !== first.length ||
          ranges.some(
            (range) =>
              range.offset !== first.offset ||
              range.length !== first.length ||
              range.digest !== first.digest ||
              range.valueOffset === undefined ||
              range.valueLength === undefined,
          )
        )
          throw new Error("Invalid APSE projection group");

        authenticate(bytes, fromDigest(first.digest));

        const decoded = new Map<string, unknown>();

        for (const range of ranges) {
          const field = layoutField(layout, range.field);

          if (!field) throw new Error("Invalid APSE projection field");

          bounded(range.valueOffset!, bytes.length);
          bounded(range.valueLength!, bytes.length - range.valueOffset!);

          decoded.set(
            range.field,
            decodeField(
              field,
              bytes.subarray(range.valueOffset!, range.valueOffset! + range.valueLength!),
            ),
          );
        }

        return decoded;
      },
    },
  };
}
