import { sha256, assertDigest } from "../integrity/integrity.js";
import type { DocumentRecord } from "./collection-schema.js";
import { ResourceExhaustedError } from "../resources/resource-manager.js";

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

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

export function isSegmentedRecord(data: Uint8Array): boolean {
  return data.byteLength >= 8 && MAGIC.equals(data.subarray(0, 8));
}

export function encodeSegmentedRecord(json: Uint8Array): Uint8Array {
  const value: unknown = JSON.parse(decoder.decode(json));

  if (!record(value)) throw new Error("Invalid document for segmented encoding");

  const fields: FieldSegment[] = [];
  const segments: Uint8Array[] = [];

  let offset = 0;

  for (const field of Object.keys(value).sort()) {
    if (field === "__proto__") throw new Error("Unsafe record field");

    const segment = Buffer.from(JSON.stringify(value[field]));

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

  if (Buffer.byteLength(JSON.stringify(document)) !== directory.logicalBytes)
    throw new Error("Segmented logical document size mismatch");

  return document;
}
