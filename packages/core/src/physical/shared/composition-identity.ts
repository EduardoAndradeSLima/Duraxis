import type { StorageDriver, StorageObject } from "@duraxis/storage";
import type { PhysicalCompositionAdmission } from "../contracts/physical-storage-strategy.js";

export interface PhysicalCompositionIdentity {
  readonly engineIdentity: "classic-v1" | "adaptive-v1";
  readonly codecFormatIdentity: string;
}

export type PhysicalCompositionInspection =
  | { readonly kind: "initialized"; readonly manifest: StorageObject }
  | { readonly kind: "marker-only"; readonly identity: PhysicalCompositionIdentity }
  | { readonly kind: "uninitialized" };

const encoder = new TextEncoder(),
  decoder = new TextDecoder("utf-8", { fatal: true }),
  MAX_IDENTITY_BYTES = 4096;

export function compositionIdentityKey(manifestKey: string): string {
  const separator = manifestKey.lastIndexOf("/");
  if (separator < 1 || manifestKey.slice(separator + 1) !== "manifest")
    throw new Error("Physical manifest key cannot bind a composition identity");
  return `${manifestKey.slice(0, separator)}/composition`;
}

/**
 * Admit a composition before invoking its format-specific metadata decoder.
 * The immutable marker is conditionally published before new manifest data, so
 * concurrent and resumed initialization share one engine/format identity.
 */
export async function admitPhysicalComposition(
  storage: StorageDriver,
  manifestKey: string,
  selected: PhysicalCompositionIdentity,
  maxManifestBytes: number,
): Promise<PhysicalCompositionAdmission> {
  validateIdentity(selected);
  if (!Number.isSafeInteger(maxManifestBytes) || maxManifestBytes < 1)
    throw new TypeError("Physical manifest byte limit is invalid");
  const identityKey = compositionIdentityKey(manifestKey),
    marker = await storage.get(identityKey, { maxBytes: MAX_IDENTITY_BYTES });
  if (marker) {
    assertMatches(decodeIdentity(marker.data), selected);
    return { kind: "admitted" };
  }

  const manifest = await storage.get(manifestKey, { maxBytes: maxManifestBytes });
  if (manifest) {
    assertSupportedLegacyHeader(manifest.data, selected);
    return { kind: "initialized", manifest };
  }

  const bytes = encodeIdentity(selected);
  try {
    const result = await storage.put(identityKey, bytes, { condition: { type: "if-absent" } });
    if (result.success) return { kind: "incomplete" };
  } catch (cause) {
    const raced = await storage.get(identityKey, { maxBytes: MAX_IDENTITY_BYTES });
    if (!raced) throw cause;
    assertMatches(decodeIdentity(raced.data), selected);
    return { kind: "admitted" };
  }

  const raced = await storage.get(identityKey, { maxBytes: MAX_IDENTITY_BYTES });
  if (!raced) throw new Error("Unresolved physical composition initialization");
  assertMatches(decodeIdentity(raced.data), selected);
  return { kind: "admitted" };
}

/** Read-only admission used by integrity and offline recovery paths. */
export async function inspectPhysicalComposition(
  storage: StorageDriver,
  manifestKey: string,
  selected: PhysicalCompositionIdentity,
  maxManifestBytes: number,
): Promise<PhysicalCompositionInspection> {
  validateIdentity(selected);
  if (!Number.isSafeInteger(maxManifestBytes) || maxManifestBytes < 1)
    throw new TypeError("Physical manifest byte limit is invalid");
  const marker = await storage.get(compositionIdentityKey(manifestKey), {
      maxBytes: MAX_IDENTITY_BYTES,
    }),
    identity = marker ? decodeIdentity(marker.data) : undefined;
  if (identity) assertMatches(identity, selected);

  const manifest = await storage.get(manifestKey, { maxBytes: maxManifestBytes });
  if (manifest) {
    if (!identity) assertSupportedLegacyHeader(manifest.data, selected);
    return { kind: "initialized", manifest };
  }
  return identity ? { kind: "marker-only", identity } : { kind: "uninitialized" };
}

function encodeIdentity(identity: PhysicalCompositionIdentity): Uint8Array {
  return encoder.encode(
    JSON.stringify({
      engineIdentity: identity.engineIdentity,
      codecFormatIdentity: identity.codecFormatIdentity,
    }),
  );
}

function decodeIdentity(bytes: Uint8Array): PhysicalCompositionIdentity {
  if (bytes.byteLength > MAX_IDENTITY_BYTES)
    throw new Error("Physical composition identity exceeds its size limit");
  let value: unknown;
  try {
    value = JSON.parse(decoder.decode(bytes));
  } catch (cause) {
    throw new Error("Corrupted physical composition identity", { cause });
  }
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join() !== "codecFormatIdentity,engineIdentity"
  )
    throw new Error("Corrupted physical composition identity");
  const engineIdentity = Reflect.get(value, "engineIdentity"),
    codecFormatIdentity = Reflect.get(value, "codecFormatIdentity");
  if (
    (engineIdentity !== "classic-v1" && engineIdentity !== "adaptive-v1") ||
    typeof codecFormatIdentity !== "string"
  )
    throw new Error("Corrupted physical composition identity");
  const identity = { engineIdentity, codecFormatIdentity };
  validateIdentity(identity);
  if (!equalBytes(encodeIdentity(identity), bytes))
    throw new Error("Noncanonical physical composition identity");
  return identity;
}

function validateIdentity(identity: PhysicalCompositionIdentity): void {
  if (
    (identity.engineIdentity !== "classic-v1" && identity.engineIdentity !== "adaptive-v1") ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(identity.codecFormatIdentity)
  )
    throw new TypeError("Invalid physical composition identity");
}

function assertMatches(
  persisted: PhysicalCompositionIdentity,
  selected: PhysicalCompositionIdentity,
): void {
  if (
    persisted.engineIdentity !== selected.engineIdentity ||
    persisted.codecFormatIdentity !== selected.codecFormatIdentity
  )
    throw new Error(
      "Persisted physical codec identity does not match the selected engine/codec composition",
    );
}

function assertSupportedLegacyHeader(
  bytes: Uint8Array,
  selected: PhysicalCompositionIdentity,
): void {
  let offset = 0;
  while (offset < bytes.byteLength && [0x20, 0x09, 0x0a, 0x0d].includes(bytes[offset]!)) offset++;
  const jsonManifest = bytes[offset] === 0x7b,
    binaryManifest =
      bytes.byteLength >= 4 &&
      bytes[0] === 0x44 &&
      bytes[1] === 0x42 &&
      bytes[2] === 0x48 &&
      bytes[3] === 0x31;
  if (
    jsonManifest &&
    selected.engineIdentity === "classic-v1" &&
    selected.codecFormatIdentity === "cpse-json-segmented-v1"
  )
    return;
  if (
    binaryManifest &&
    selected.engineIdentity === "adaptive-v1" &&
    selected.codecFormatIdentity === "binary-v1"
  )
    return;
  throw new Error(
    "Persisted physical codec identity is missing or incompatible with this engine/codec composition",
  );
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);
}
