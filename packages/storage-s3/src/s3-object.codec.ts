import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { StorageError } from "@duraxis/storage";

const MAGIC = Buffer.from("DRXS3v2\0");
export const HEADER_BYTES = 152;
export type ObjectState = "live" | "deleted";

function binding(identity: string): Buffer {
  return createHash("sha256").update(identity).digest();
}

export function encodeObject(data: Uint8Array, identity: string, state: ObjectState): Uint8Array {
  const physical = new Uint8Array(HEADER_BYTES + data.byteLength);

  physical.set(MAGIC);
  physical[8] = state == "live" ? 1 : 0;

  new DataView(physical.buffer).setBigUint64(16, BigInt(data.byteLength), false);

  physical.set(randomBytes(32), 24);
  physical.set(binding(identity), 56);
  physical.set(data, HEADER_BYTES);
  physical.set(createHash("sha256").update(data).digest(), 88);
  physical.set(createHash("sha256").update(physical.subarray(0, 120)).digest(), 120);

  return physical;
}

export function decodeObject(
  physical: Uint8Array,
  identity?: string,
  state?: ObjectState,
): Uint8Array {
  validateHeader(physical.subarray(0, HEADER_BYTES), identity, state);

  const data = physical.subarray(HEADER_BYTES);
  const digest = createHash("sha256").update(data).digest();

  if (
    !timingSafeEqual(digest, physical.subarray(88, 120)) ||
    new DataView(physical.buffer, physical.byteOffset, physical.byteLength).getBigUint64(
      16,
      false,
    ) != BigInt(data.byteLength) ||
    (identity !== undefined && !timingSafeEqual(binding(identity), physical.subarray(56, 88))) ||
    (state !== undefined && physical[8] != (state == "live" ? 1 : 0)) ||
    (physical[8] == 0 && data.byteLength != 0)
  )
    throw new StorageError("S3 storage object integrity check failed", "CORRUPTION");

  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function validateHeader(header: Uint8Array, identity?: string, state?: ObjectState): ObjectState {
  if (
    header.byteLength != HEADER_BYTES ||
    !MAGIC.equals(header.subarray(0, 8)) ||
    (header[8] != 0 && header[8] != 1) ||
    header.subarray(9, 16).some((byte) => byte != 0) ||
    !timingSafeEqual(
      createHash("sha256").update(header.subarray(0, 120)).digest(),
      header.subarray(120),
    ) ||
    (identity !== undefined && !timingSafeEqual(binding(identity), header.subarray(56, 88))) ||
    (state !== undefined && header[8] != (state == "live" ? 1 : 0))
  )
    throw new StorageError("Invalid S3 storage object header", "CORRUPTION");

  return header[8] == 1 ? "live" : "deleted";
}

export function isVersion(version: unknown): version is string {
  return typeof version == "string" && /^"[\x21\x23-\x7e]{1,256}"$/.test(version);
}

export function requireVersion(version: unknown): string {
  if (!isVersion(version)) throw new StorageError("Missing or invalid S3 ETag", "CORRUPTION");
  return version;
}

export function objectState(
  metadata: Record<string, string> | undefined,
  identity?: string,
): ObjectState {
  if (
    metadata?.["duraxis-format"] != "2" ||
    !["live", "deleted"].includes(metadata["duraxis-state"]) ||
    typeof metadata["duraxis-header"] != "string" ||
    metadata["duraxis-header"].length != 204
  )
    throw new StorageError("Unrecognized S3 object metadata in Duraxis namespace", "CORRUPTION");

  const header = Buffer.from(metadata["duraxis-header"], "base64");

  if (header.toString("base64") !== metadata["duraxis-header"])
    throw new StorageError("Invalid S3 metadata header encoding", "CORRUPTION");

  return validateHeader(header, identity, metadata["duraxis-state"] as ObjectState);
}
