import type { OwnershipLock, OwnershipLease } from "../../../../commit/metadata-models.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function encodeOwnership(value: OwnershipLock | OwnershipLease, lease: boolean): Uint8Array {
  return encoder.encode(
    JSON.stringify({
      ...value,
      identity: lease ? "duraxis.stable.lease" : "duraxis.stable.lock",
      format: 1,
    }),
  );
}

export function decodeOwnership(bytes: Uint8Array, lease: boolean): unknown {
  const { identity, format, ...value } = JSON.parse(decoder.decode(bytes));

  if (
    !identity ||
    !format ||
    format !== 1 ||
    identity !== (lease ? "duraxis.stable.lease" : "duraxis.stable.lock")
  )
    throw new Error("Unsupported ownership record format");

  return value;
}
