import { lstat } from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  StorageError,
  verifyStorageRange,
  type StorageRange,
  type StorageRangeReadOptions,
} from "@duraxis/storage";
import type { FileHandle } from "node:fs/promises";

const OBJECT_MAGIC = Buffer.from("DXSOBJ01", "ascii");
const MAX_HEADER_BYTES = 16 * 1024;
export const MAX_JOURNAL_FRAME_BYTES = 64 * 1024;

export interface StoredMetadata {
  readonly version: string;
  readonly createdAt: number;
  readonly size: number;
  readonly digest: string;
}

export type JournalPayload =
  | ({
      readonly format: 1;
      readonly sequence: number;
      readonly op: "put";
      readonly key: string;
    } & StoredMetadata)
  | { readonly format: 1; readonly sequence: number; readonly op: "delete"; readonly key: string };

export interface DecodedJournal {
  readonly frames: readonly JournalPayload[];
  readonly validBytes: number;
  readonly incompleteTail: boolean;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function sha256(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function corruption(message: string, cause?: unknown): StorageError {
  return new StorageError(message, "CORRUPTION", cause == null ? undefined : { cause });
}

function parseRecord(bytes: Uint8Array, label: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(decoder.decode(bytes));
    if (!value || typeof value != "object" || Array.isArray(value))
      throw new Error("not an object");
    return value as Record<string, unknown>;
  } catch (cause) {
    throw corruption(`Invalid ${label}`, cause);
  }
}

function validDigest(value: unknown): value is string {
  return typeof value == "string" && /^[0-9a-f]{64}$/.test(value);
}

function validateMetadata(
  value: Record<string, unknown>,
): asserts value is Record<string, unknown> & StoredMetadata {
  if (
    typeof value.version != "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      value.version,
    ) ||
    !Number.isSafeInteger(value.createdAt) ||
    (value.createdAt as number) < 0 ||
    !Number.isSafeInteger(value.size) ||
    (value.size as number) < 0 ||
    !validDigest(value.digest)
  )
    throw corruption("Invalid physical object metadata");
}

export function encodePhysicalObject(
  key: string,
  metadata: StoredMetadata,
  data: Uint8Array,
): Uint8Array {
  const headerPayload = {
    identity: "duraxis.stable.disk-object",
    format: 1 as const,
    key,
    version: metadata.version,
    createdAt: metadata.createdAt,
    size: metadata.size,
    digest: metadata.digest,
  };
  const canonical = JSON.stringify(headerPayload);
  const header = encoder.encode(JSON.stringify({ ...headerPayload, checksum: sha256(canonical) }));
  if (header.byteLength > MAX_HEADER_BYTES)
    throw new StorageError("Object metadata is too large", "RESOURCE_LIMIT");
  const result = new Uint8Array(OBJECT_MAGIC.length + 4 + header.length + data.length);
  result.set(OBJECT_MAGIC, 0);
  new DataView(result.buffer).setUint32(OBJECT_MAGIC.length, header.length, false);
  result.set(header, OBJECT_MAGIC.length + 4);
  result.set(data, OBJECT_MAGIC.length + 4 + header.length);
  return result;
}

function decodePhysicalHeader(
  bytes: Uint8Array,
  expectedKey: string,
  expected: StoredMetadata,
): number {
  if (
    bytes.byteLength < OBJECT_MAGIC.length + 4 ||
    !Buffer.from(bytes.subarray(0, OBJECT_MAGIC.length)).equals(OBJECT_MAGIC)
  )
    throw corruption("Invalid physical object magic");
  const headerLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
    OBJECT_MAGIC.length,
    false,
  );
  if (
    headerLength == 0 ||
    headerLength > MAX_HEADER_BYTES ||
    OBJECT_MAGIC.length + 4 + headerLength > bytes.byteLength
  )
    throw corruption("Invalid physical object header length");
  const header = parseRecord(
    bytes.subarray(OBJECT_MAGIC.length + 4, OBJECT_MAGIC.length + 4 + headerLength),
    "physical object header",
  );
  const fields = Object.keys(header).sort().join(",");
  if (
    fields != "checksum,createdAt,digest,format,identity,key,size,version" ||
    header.identity !== "duraxis.stable.disk-object" ||
    header.format != 1 ||
    typeof header.key != "string" ||
    typeof header.checksum != "string"
  )
    throw corruption("Invalid physical object header");
  validateMetadata(header);
  const canonical = JSON.stringify({
    identity: "duraxis.stable.disk-object",
    format: 1,
    key: header.key,
    version: header.version,
    createdAt: header.createdAt,
    size: header.size,
    digest: header.digest,
  });
  if (sha256(canonical) != header.checksum)
    throw corruption("Physical metadata integrity check failed");
  if (
    header.key != expectedKey ||
    header.version != expected.version ||
    header.createdAt != expected.createdAt ||
    header.size != expected.size ||
    header.digest != expected.digest
  )
    throw corruption("Physical object does not match journal metadata");
  return OBJECT_MAGIC.length + 4 + headerLength;
}

export function decodePhysicalObject(
  bytes: Uint8Array,
  expectedKey: string,
  expected: StoredMetadata,
): Uint8Array {
  const data = bytes.subarray(decodePhysicalHeader(bytes, expectedKey, expected));
  if (data.byteLength != expected.size || sha256(data) != expected.digest)
    throw corruption("Physical object payload integrity check failed");
  return data;
}

export async function readPhysicalObject(
  handle: FileHandle,
  key: string,
  expected: StoredMetadata,
  maximum: number,
  signal?: AbortSignal,
  path?: string,
  openedWithoutFollowing = false,
  onRead?: (bytes: number) => void,
  selection?: { readonly range: StorageRange; readonly options: StorageRangeReadOptions },
): Promise<Uint8Array> {
  signal?.throwIfAborted();

  const info = await handle.stat({ bigint: true });

  if (!info.isFile() || info.nlink !== 1n)
    throw corruption("Physical object must be a regular file with one link");

  const checkPath = async () => {
    if (path === undefined) return;

    const entry = await lstat(path, { bigint: true }).catch((cause: unknown) => {
      throw corruption("Physical object path disappeared", cause);
    });

    if (!entry.isFile() || entry.isSymbolicLink() || entry.dev != info.dev || entry.ino != info.ino)
      throw corruption("Physical object path was replaced or is an alias");

    return entry;
  };

  if (!openedWithoutFollowing) await checkPath();

  if ((selection?.range.length ?? expected.size) > maximum)
    throw new StorageError("Storage read exceeds byte limit", "RESOURCE_LIMIT");

  if (info.size < 12n || info.size > BigInt(12 + MAX_HEADER_BYTES + expected.size))
    throw corruption("Invalid physical object size");

  const read = async (buffer: Uint8Array, position: number) => {
    let offset = 0;

    while (offset < buffer.byteLength) {
      signal?.throwIfAborted();

      const result = await handle.read(
        buffer,
        offset,
        Math.min(64 * 1024, buffer.byteLength - offset),
        position + offset,
      );
      if (!result.bytesRead) throw corruption("Truncated physical object");
      onRead?.(result.bytesRead);
      offset += result.bytesRead;
    }
  };

  if (selection) {
    const prefix = new Uint8Array(12);

    await read(prefix, 0);

    const length = new DataView(prefix.buffer).getUint32(8, false);

    if (
      !OBJECT_MAGIC.equals(prefix.subarray(0, 8)) ||
      length < 1 ||
      length > MAX_HEADER_BYTES ||
      info.size !== BigInt(12 + length + expected.size)
    )
      throw corruption("Invalid physical object envelope length");

    const header = new Uint8Array(12 + length);

    header.set(prefix);

    await read(header.subarray(12), 12);

    const payloadOffset = decodePhysicalHeader(header, key, expected);

    if (selection.range.offset + selection.range.length > expected.size)
      throw corruption("Range exceeds physical payload");

    const data = new Uint8Array(selection.range.length);

    await read(data, payloadOffset + selection.range.offset);

    const after = (await checkPath()) ?? (await handle.stat({ bigint: true }));
    if (
      after.size !== info.size ||
      after.mtimeNs !== info.mtimeNs ||
      after.ctimeNs !== info.ctimeNs
    )
      throw corruption("Physical object changed during range read");

    verifyStorageRange(data, selection.range, selection.options, expected.version, expected.size);

    return data;
  }

  let physical: Uint8Array;

  if (info.size <= 64n * 1024n) {
    physical = new Uint8Array(Number(info.size));
    await read(physical, 0);
  } else {
    const prefix = new Uint8Array(12);

    await read(prefix, 0);
    const headerLength = new DataView(prefix.buffer).getUint32(8, false);

    if (
      !OBJECT_MAGIC.equals(prefix.subarray(0, 8)) ||
      headerLength < 1 ||
      headerLength > MAX_HEADER_BYTES ||
      info.size !== BigInt(12 + headerLength + expected.size)
    )
      throw corruption("Invalid physical object envelope length");

    physical = new Uint8Array(Number(info.size));
    physical.set(prefix);

    await read(physical.subarray(12), 12);
  }

  const after = (await checkPath()) ?? (await handle.stat({ bigint: true }));

  if (after.size != info.size || after.mtimeNs != info.mtimeNs || after.ctimeNs != info.ctimeNs)
    throw corruption("Physical object changed during read");

  signal?.throwIfAborted();

  return decodePhysicalObject(physical, key, expected);
}

export function encodeJournalFrame(payload: JournalPayload): Uint8Array {
  if (payload.format !== 1) throw corruption("Unsupported journal format");
  const stable = { ...payload, identity: "duraxis.stable.journal" };
  const canonical = JSON.stringify(stable);
  const body = encoder.encode(JSON.stringify({ ...stable, checksum: sha256(canonical) }));
  if (body.byteLength > MAX_JOURNAL_FRAME_BYTES)
    throw new StorageError("Journal frame is too large", "RESOURCE_LIMIT");
  const result = new Uint8Array(4 + body.byteLength);
  new DataView(result.buffer).setUint32(0, body.byteLength, false);
  result.set(body, 4);
  return result;
}

function decodeFrame(bytes: Uint8Array, expectedSequence: number): JournalPayload {
  const record = parseRecord(bytes, "storage journal frame");
  if (
    record.identity !== "duraxis.stable.journal" ||
    record.format != 1 ||
    record.sequence != expectedSequence ||
    (record.op != "put" && record.op != "delete") ||
    typeof record.key != "string" ||
    typeof record.checksum != "string"
  )
    throw corruption("Invalid storage journal frame");
  let payload: JournalPayload;
  if (record.op == "put") {
    if (
      Object.keys(record).sort().join(",") !=
      "checksum,createdAt,digest,format,identity,key,op,sequence,size,version"
    )
      throw corruption("Invalid put journal frame layout");
    validateMetadata(record);
    payload = {
      format: 1,
      sequence: expectedSequence,
      op: "put",
      key: record.key,
      version: record.version,
      createdAt: record.createdAt,
      size: record.size,
      digest: record.digest,
    };
  } else {
    if (Object.keys(record).sort().join(",") != "checksum,format,identity,key,op,sequence")
      throw corruption("Invalid delete journal frame layout");
    payload = { format: 1, sequence: expectedSequence, op: "delete", key: record.key };
  }
  if (sha256(JSON.stringify({ ...payload, identity: "duraxis.stable.journal" })) != record.checksum)
    throw corruption("Storage journal integrity check failed");
  return payload;
}

export function decodeJournal(bytes: Uint8Array): DecodedJournal {
  const frames: JournalPayload[] = [];
  let offset = 0;
  let sequence = 1;
  while (offset < bytes.byteLength) {
    if (bytes.byteLength - offset < 4) return { frames, validBytes: offset, incompleteTail: true };
    const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
    if (length == 0 || length > MAX_JOURNAL_FRAME_BYTES)
      throw corruption("Invalid storage journal frame length");
    if (bytes.byteLength - offset - 4 < length)
      return { frames, validBytes: offset, incompleteTail: true };
    frames.push(decodeFrame(bytes.subarray(offset + 4, offset + 4 + length), sequence++));
    offset += 4 + length;
  }
  return { frames, validBytes: offset, incompleteTail: false };
}

export async function replayJournal(
  handle: {
    stat(): Promise<{ readonly size: number }>;
    read(
      buffer: Uint8Array,
      offset: number,
      length: number,
      position: number,
    ): Promise<{ readonly bytesRead: number }>;
  },
  maxBytes: number,
  consume: (payload: JournalPayload) => void,
): Promise<Omit<DecodedJournal, "frames">> {
  const info = await handle.stat();

  if (info.size > maxBytes)
    throw new StorageError("Storage journal exceeds configured limit", "RESOURCE_LIMIT");

  let offset = 0;
  let sequence = 1;

  const read = async (buffer: Uint8Array, position: number) => {
    let received = 0;

    while (received < buffer.byteLength) {
      const result = await handle.read(
        buffer,
        received,
        buffer.byteLength - received,
        position + received,
      );

      if (!result.bytesRead) break;

      received += result.bytesRead;
    }

    return received;
  };

  while (offset < info.size) {
    const header = new Uint8Array(4);

    if ((await read(header, offset)) != 4) return { validBytes: offset, incompleteTail: true };

    const length = new DataView(header.buffer).getUint32(0, false);

    if (!length || length > MAX_JOURNAL_FRAME_BYTES)
      throw corruption("Invalid storage journal frame length");

    const payload = new Uint8Array(length);

    if ((await read(payload, offset + 4)) != length)
      return { validBytes: offset, incompleteTail: true };

    consume(decodeFrame(payload, sequence++));

    offset += 4 + length;
  }

  return { validBytes: offset, incompleteTail: false };
}
