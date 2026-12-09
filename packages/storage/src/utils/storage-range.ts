import { createHash } from "node:crypto";
import { StorageError } from "../errors/storage.error.js";
import type {
  StorageRange,
  StorageRangeReadOptions,
} from "../contracts/storage-driver.interface.js";

export function captureStorageRange(
  range: StorageRange,
  options: StorageRangeReadOptions,
): { range: StorageRange; options: StorageRangeReadOptions } {
  const captured = { offset: range?.offset, length: range?.length };
  const read = {
    ...options,
    ...(options?.segments
      ? { segments: Object.freeze(options.segments.map((s) => Object.freeze({ ...s }))) }
      : {}),
  };
  if (
    !Number.isSafeInteger(captured.offset) ||
    captured.offset < 0 ||
    !Number.isSafeInteger(captured.length) ||
    captured.length < 1 ||
    !Number.isSafeInteger(captured.offset + captured.length) ||
    (read.expectedDigest !== undefined
      ? typeof read.expectedDigest !== "string" ||
        !/^[a-f0-9]{64}$/.test(read.expectedDigest) ||
        read.segments !== undefined
      : !read.segments?.length || read.segments.length > 4096) ||
    (read.expectedVersion !== undefined &&
      (typeof read.expectedVersion !== "string" || !read.expectedVersion)) ||
    (read.maxBytes !== undefined && (!Number.isSafeInteger(read.maxBytes) || read.maxBytes < 0))
  )
    throw new RangeError("Invalid authenticated storage range");
  let end = 0;
  for (const segment of read.segments ?? []) {
    if (
      !Number.isSafeInteger(segment.offset) ||
      segment.offset < end ||
      !Number.isSafeInteger(segment.length) ||
      segment.length < 1 ||
      segment.offset + segment.length > captured.length ||
      !/^[a-f0-9]{64}$/.test(segment.digest)
    )
      throw new RangeError("Invalid authenticated range segment");
    end = segment.offset + segment.length;
  }
  if (captured.length > (read.maxBytes ?? 16 * 1024 * 1024))
    throw new StorageError("Storage range exceeds byte limit", "RESOURCE_LIMIT");
  read.signal?.throwIfAborted();
  return { range: Object.freeze(captured), options: Object.freeze(read) };
}

export function verifyStorageRange(
  data: Uint8Array,
  range: StorageRange,
  options: StorageRangeReadOptions,
  version: string,
  size: number,
): void {
  ({ range, options } = captureStorageRange(range, options));
  options.signal?.throwIfAborted();
  if (
    !Number.isSafeInteger(size) ||
    size < range.offset + range.length ||
    data.byteLength !== range.length ||
    (options.expectedVersion !== undefined && options.expectedVersion !== version) ||
    (options.expectedDigest !== undefined &&
      createHash("sha256").update(data).digest("hex") !== options.expectedDigest) ||
    options.segments?.some(
      (s) =>
        createHash("sha256")
          .update(data.subarray(s.offset, s.offset + s.length))
          .digest("hex") !== s.digest,
    )
  )
    throw new StorageError(
      "Authenticated storage range integrity or version mismatch",
      "CORRUPTION",
    );
}
