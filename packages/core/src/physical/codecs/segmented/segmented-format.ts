import { sha256, assertDigest } from "../../../integrity/integrity.js";
import type { DocumentRecord } from "../../../catalog/collection-schema-model.js";
import { serializeDocumentJson } from "../../../catalog/collection-schema-model.js";
import { ResourceExhaustedError } from "../../../resources/resource-manager.js";
import { estimateBytes } from "../../../resources/resource-manager.js";
import type { StorageRangeObject } from "@duraxis/storage";
import type {
  RecordFieldRange,
  RecordProjectionRead,
  RecordReadRepresentation,
} from "../../contracts/physical-codec.js";

const MAGIC = Buffer.from("DXREC002");

export const RECORD_HEADER_BYTES = 16;
export const MAX_RECORD_DIRECTORY_BYTES = 256 * 1024;

const decoder = new TextDecoder("utf-8", { fatal: true });

export interface FieldSegment {
  readonly field: string;
  readonly offset: number;
  readonly length: number;
  readonly digest: string;
}

export interface RecordDirectory {
  readonly format: 2;
  readonly logicalBytes: number;
  readonly payloadBytes: number;
  readonly directoryBytes: number;
  readonly fields: readonly FieldSegment[];
}

export interface SegmentedObjectSuffix {
  readonly serializedSize: number;
  readonly metadataSize: number;
  readonly metadataDigest: string;
  readonly range: { readonly offset: number; readonly length: number };
  readonly representation?: RecordReadRepresentation["representation"];
}

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

export function isSegmentedRecord(data: Uint8Array): boolean {
  return data.byteLength >= 8 && MAGIC.equals(data.subarray(0, 8));
}

export function createObjectSuffix(data: Uint8Array): string | undefined {
  if (!isSegmentedRecord(data)) return undefined;
  const metadataSize = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(
    8,
    false,
  );
  decodeRecordDirectory(data.subarray(0, metadataSize));
  return `${metadataSize}~${data.byteLength}~${sha256(data.subarray(0, metadataSize))}`;
}

export function parseObjectSuffix(suffix: string): SegmentedObjectSuffix {
  const match = /^([1-9][0-9]{0,5})~([1-9][0-9]{0,9})~([a-f0-9]{64})$/.exec(suffix);
  if (!match) throw new Error("Invalid segmented object reference metadata");
  const metadataSize = Number(match[1]),
    serializedSize = Number(match[2]);
  if (metadataSize < RECORD_HEADER_BYTES || metadataSize > MAX_RECORD_DIRECTORY_BYTES)
    throw new Error("Invalid segmented reference directory size");
  if (!Number.isSafeInteger(serializedSize) || serializedSize < metadataSize)
    throw new Error("Invalid segmented reference record size");
  return {
    serializedSize,
    metadataSize,
    metadataDigest: match[3]!,
    range: { offset: 0, length: metadataSize },
    representation: {
      kind: "self-describing",
      formatIdentity: "cpse-json-segmented-v1",
      selectiveRead: {
        kind: "authenticated-directory",
        offset: 0,
        length: metadataSize,
        digest: match[3]!,
      },
    },
  };
}

export function verifyObjectSuffix(suffix: string | undefined, data: Uint8Array): void {
  if (suffix === undefined) {
    return;
  }
  const reference = parseObjectSuffix(suffix);
  if (!isSegmentedRecord(data) || data.byteLength !== reference.serializedSize)
    throw new Error("Segmented reference record size mismatch");
  assertDigest(data.subarray(0, reference.metadataSize), reference.metadataDigest);
  const directory = decodeRecordDirectory(data.subarray(0, reference.metadataSize));
  if (data.byteLength !== directory.directoryBytes + directory.payloadBytes)
    throw new Error("Segmented record size mismatch");
}

export function planStorageRead(
  reference: string | RecordReadRepresentation,
): RecordProjectionRead | undefined {
  let metadataSize: number, serializedSize: number, expectedDigest: string;
  if (typeof reference === "string") {
    const match = /~([1-9][0-9]{0,5})~([1-9][0-9]{0,9})~([a-f0-9]{64})$/.exec(reference);
    if (!match) return undefined;
    metadataSize = Number(match[1]);
    serializedSize = Number(match[2]);
    expectedDigest = match[3]!;
  } else {
    const directory = reference.representation.selectiveRead;
    if (
      reference.representation.kind !== "self-describing" ||
      reference.representation.formatIdentity !== "cpse-json-segmented-v1" ||
      directory?.kind !== "authenticated-directory"
    )
      return undefined;
    metadataSize = directory.length;
    serializedSize = reference.serializedSize;
    expectedDigest = directory.digest;
  }
  if (
    metadataSize < RECORD_HEADER_BYTES ||
    metadataSize > MAX_RECORD_DIRECTORY_BYTES ||
    !Number.isSafeInteger(serializedSize) ||
    serializedSize < metadataSize
  )
    throw new Error("Invalid segmented record reference");

  return {
    range: { offset: 0, length: metadataSize },
    expectedDigest,
    recordBytes: serializedSize,
    workingBytes(cached) {
      return metadataSize * (cached ? 3 : 8);
    },
    decodeMetadata(response: StorageRangeObject) {
      assertDigest(response.data, expectedDigest);
      const directory = decodeRecordDirectory(response.data);
      if (
        response.objectSize !== serializedSize ||
        response.objectSize !== directory.directoryBytes + directory.payloadBytes
      )
        throw new Error("Segmented object length mismatch");
      return {
        logicalBytes: directory.logicalBytes,
        recordBytes: directory.directoryBytes + directory.payloadBytes,
        cacheBytes: estimateBytes(directory),
        fields: directory.fields.map((field) => ({
          ...field,
          offset: directory.directoryBytes + field.offset,
        })),
      };
    },
    validateFieldResponse(response, range, version) {
      if (
        !response ||
        response.offset !== range.offset ||
        response.data.byteLength !== range.length ||
        response.objectSize !== serializedSize ||
        response.version !== version
      )
        throw new Error("Invalid segmented field range response");
      return response;
    },
    fieldDecoder: {
      kind: "individual",
      decodeField(data: Uint8Array, field: RecordFieldRange) {
        assertDigest(data, field.digest);
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
      },
    },
  };
}

export function encodeSegmentedRecord(json: Uint8Array): Uint8Array {
  const value: unknown = JSON.parse(decoder.decode(json));

  if (!record(value)) throw new Error("Invalid document for segmented encoding");

  const fields: FieldSegment[] = [];
  const segments: Uint8Array[] = [];

  let offset = 0;

  for (const field of Object.keys(value).sort()) {
    if (field === "__proto__") throw new Error("Unsafe record field");

    const segment = Buffer.from(serializeDocumentJson(value[field], Number.MAX_SAFE_INTEGER));

    fields.push({ field, offset, length: segment.byteLength, digest: sha256(segment) });
    segments.push(segment);

    offset += segment.byteLength;
  }

  if (fields.length > 4096) throw new Error("Too many segmented record fields");

  const directory = Buffer.from(
    JSON.stringify({ format: 2, logicalBytes: json.byteLength, payloadBytes: offset, fields }),
  );

  if (directory.byteLength + RECORD_HEADER_BYTES > MAX_RECORD_DIRECTORY_BYTES)
    throw new Error("Segmented record directory exceeds byte limit");

  const result = new Uint8Array(RECORD_HEADER_BYTES + directory.byteLength + offset);

  result.set(MAGIC);

  const view = new DataView(result.buffer);

  view.setUint32(8, directory.byteLength + RECORD_HEADER_BYTES, false);
  view.setUint32(12, result.byteLength, false);

  result.set(directory, RECORD_HEADER_BYTES);

  for (let i = 0; i < fields.length; i++)
    result.set(segments[i]!, RECORD_HEADER_BYTES + directory.byteLength + fields[i]!.offset);

  return result;
}

export function decodeRecordDirectory(data: Uint8Array): RecordDirectory {
  if (
    !isSegmentedRecord(data) ||
    data.byteLength < RECORD_HEADER_BYTES ||
    data.byteLength > MAX_RECORD_DIRECTORY_BYTES
  )
    throw new Error("Invalid segmented record header");

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  const directoryBytes = view.getUint32(8, false),
    totalBytes = view.getUint32(12, false);

  if (directoryBytes !== data.byteLength || totalBytes < directoryBytes)
    throw new Error("Invalid segmented record directory bounds");

  const value: unknown = JSON.parse(decoder.decode(data.subarray(RECORD_HEADER_BYTES)));

  if (
    !record(value) ||
    Object.keys(value).sort().join() !== "fields,format,logicalBytes,payloadBytes" ||
    value.format !== 2 ||
    !Number.isSafeInteger(value.logicalBytes) ||
    typeof value.logicalBytes !== "number" ||
    value.logicalBytes < 2 ||
    !Number.isSafeInteger(value.payloadBytes) ||
    typeof value.payloadBytes !== "number" ||
    value.payloadBytes < 0 ||
    value.payloadBytes + directoryBytes !== totalBytes ||
    !Array.isArray(value.fields) ||
    value.fields.length > 4096
  )
    throw new Error("Invalid segmented record directory");

  const fields: FieldSegment[] = [];

  let end = 0,
    previous: string | undefined;

  for (const entry of value.fields) {
    if (
      !record(entry) ||
      Object.keys(entry).sort().join() !== "digest,field,length,offset" ||
      typeof entry.field !== "string" ||
      entry.field === "__proto__" ||
      (previous !== undefined && entry.field <= previous) ||
      typeof entry.offset !== "number" ||
      !Number.isSafeInteger(entry.offset) ||
      entry.offset !== end ||
      typeof entry.length !== "number" ||
      !Number.isSafeInteger(entry.length) ||
      entry.length < 1 ||
      typeof entry.digest !== "string" ||
      !/^[a-f0-9]{64}$/.test(entry.digest) ||
      entry.offset + entry.length > value.payloadBytes
    )
      throw new Error("Invalid or overlapping segmented field descriptor");

    fields.push(
      Object.freeze({
        field: entry.field,
        offset: entry.offset,
        length: entry.length,
        digest: entry.digest,
      }),
    );

    end += entry.length;
    previous = entry.field;
  }

  if (end !== value.payloadBytes) throw new Error("Incomplete segmented field directory");

  return Object.freeze({
    format: 2,
    logicalBytes: value.logicalBytes,
    payloadBytes: value.payloadBytes,
    directoryBytes,
    fields: Object.freeze(fields),
  });
}

export function decodeSegmentedRecord(
  data: Uint8Array,
  maxLogicalBytes = Infinity,
): DocumentRecord {
  if (data.byteLength < RECORD_HEADER_BYTES) throw new Error("Truncated segmented record");

  const size = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(8, false);
  const directory = decodeRecordDirectory(data.subarray(0, size));

  if (directory.logicalBytes > maxLogicalBytes)
    throw new ResourceExhaustedError("documentBytes", maxLogicalBytes);

  if (data.byteLength !== size + directory.payloadBytes)
    throw new Error("Truncated segmented record payload");

  const document: DocumentRecord = {};

  for (const field of directory.fields) {
    const bytes = data.subarray(size + field.offset, size + field.offset + field.length);

    assertDigest(bytes, field.digest);

    Object.defineProperty(document, field.field, {
      value: JSON.parse(decoder.decode(bytes)),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  if (
    Buffer.byteLength(serializeDocumentJson(document, Number.MAX_SAFE_INTEGER)) !==
    directory.logicalBytes
  )
    throw new Error("Segmented logical document size mismatch");

  return document;
}
