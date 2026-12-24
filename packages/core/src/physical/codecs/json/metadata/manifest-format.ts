import type { Manifest, AtomicControlHead } from "../../../../commit/metadata-models.js";
import { randomUUID } from "node:crypto";
import { sha256, assertDigest } from "../../../../integrity/integrity.js";
import {
  validateCollection,
  assertRuntimeSchemaSupported,
  serializeDocumentJson,
  normalizeCollection,
  type CollectionDefinition,
} from "../../../../catalog/collection-schema-model.js";

import { TRANSACTION_ID } from "../../../../commit/metadata-validation.js";

export const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const json = (value: unknown) => serializeDocumentJson(value, MAX_MANIFEST_BYTES, true);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value == "object" && value != null && !Array.isArray(value);
}

function sorted<V>(items: ReadonlyMap<string, V>): Record<string, V> {
  return Object.fromEntries([...items].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function normalizedCatalog(
  catalog: ReadonlyMap<string, CollectionDefinition>,
): Record<string, CollectionDefinition> {
  const normalized = new Map<string, CollectionDefinition>();

  for (const [name, schema] of catalog) {
    validateCollection(schema);
    assertRuntimeSchemaSupported(schema);

    if (schema.name != name) throw new Error("Collection catalog name mismatch");

    normalized.set(name, normalizeCollection(schema));
  }

  return sorted(normalized);
}

function payload(manifest: Manifest) {
  return {
    identity: "duraxis.stable.manifest",
    format: manifest.format,
    transactionId: manifest.transactionId,
    commitHead: manifest.commitHead,
    primaryRoot: manifest.primaryRoot,
    indexRoots: sorted(manifest.indexRoots),
    catalog: normalizedCatalog(manifest.catalog),
    ...(manifest.physicalCodecIdentity ? { codecIdentity: manifest.physicalCodecIdentity } : {}),
    ...(manifest.physicalLayouts?.size
      ? { physicalLayouts: sorted(manifest.physicalLayouts) }
      : {}),
    ...(manifest.physicalLineages?.size
      ? { physicalLineages: sorted(manifest.physicalLineages) }
      : {}),
    ...(manifest.physicalMaintenance?.size
      ? { physicalMaintenance: sorted(manifest.physicalMaintenance) }
      : {}),
  };
}

function encodeDataManifest(manifest: Manifest): Uint8Array {
  const data = payload(manifest);
  const checksum = sha256(encoder.encode(json(data)));

  const bytes = encoder.encode(json({ ...data, checksum }));

  if (bytes.byteLength > MAX_MANIFEST_BYTES) throw new Error("Duraxis manifest exceeds size limit");

  return bytes;
}

function decodeDataManifest(bytes: Uint8Array): Manifest {
  if (bytes.byteLength > MAX_MANIFEST_BYTES) throw new Error("Duraxis manifest exceeds size limit");

  const parsed: unknown = JSON.parse(decoder.decode(bytes));

  if (!isRecord(parsed)) throw new Error("Invalid Duraxis manifest");

  const fields = Object.keys(parsed).sort().join(",");
  const allowedFields = new Set([
    "catalog",
    "checksum",
    "codecIdentity",
    "commitHead",
    "format",
    "identity",
    "indexRoots",
    "physicalLayouts",
    "physicalLineages",
    "physicalMaintenance",
    "primaryRoot",
    "transactionId",
  ]);
  if (
    ![
      "catalog",
      "checksum",
      "commitHead",
      "format",
      "identity",
      "indexRoots",
      "primaryRoot",
      "transactionId",
    ].every((field) => Object.hasOwn(parsed, field)) ||
    Object.keys(parsed).some((field) => !allowedFields.has(field))
  )
    throw new Error("Invalid Duraxis manifest layout");

  if (
    parsed.identity !== "duraxis.stable.manifest" ||
    parsed.format !== 1 ||
    typeof parsed.transactionId != "string" ||
    (parsed.commitHead != null && typeof parsed.commitHead != "string") ||
    (parsed.primaryRoot != null && typeof parsed.primaryRoot != "string") ||
    (parsed.codecIdentity !== undefined &&
      (typeof parsed.codecIdentity !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(parsed.codecIdentity))) ||
    typeof parsed.checksum != "string" ||
    !isRecord(parsed.indexRoots) ||
    !isRecord(parsed.catalog)
  )
    throw new Error("Invalid Duraxis manifest metadata");

  const indexRoots = new Map<string, string | null>();

  for (const [name, root] of Object.entries(parsed.indexRoots)) {
    if (root != null && typeof root != "string") throw new Error("Invalid index root");
    indexRoots.set(name, root!);
  }

  const catalog = new Map<string, CollectionDefinition>();

  for (const [name, value] of Object.entries(parsed.catalog)) {
    if (!isRecord(value) || !Array.isArray(value.indexes))
      throw new Error("Invalid collection definition");

    const schema = value as unknown as CollectionDefinition;

    validateCollection(schema);
    assertRuntimeSchemaSupported(schema);
    catalog.set(name, normalizeCollection(schema));
  }

  const stringMap = (field: string): Map<string, string> | undefined => {
    const value = parsed[field];
    if (value === undefined) return undefined;
    if (!isRecord(value) || Object.values(value).some((entry) => typeof entry !== "string"))
      throw new Error(`Invalid ${field} manifest metadata`);
    return new Map(Object.entries(value) as [string, string][]);
  };
  const physicalMaintenance = parsed.physicalMaintenance;
  if (
    physicalMaintenance !== undefined &&
    (!isRecord(physicalMaintenance) ||
      Object.values(physicalMaintenance).some(
        (entry) => typeof entry !== "number" || !Number.isSafeInteger(entry) || entry < 0,
      ))
  )
    throw new Error("Invalid physical maintenance manifest metadata");

  const manifest: Manifest = {
    format: parsed.format,
    transactionId: parsed.transactionId,
    commitHead: parsed.commitHead!,
    primaryRoot: parsed.primaryRoot!,
    indexRoots,
    catalog,
    ...(typeof parsed.codecIdentity === "string"
      ? { physicalCodecIdentity: parsed.codecIdentity }
      : {}),
    ...(stringMap("physicalLayouts") ? { physicalLayouts: stringMap("physicalLayouts") } : {}),
    ...(stringMap("physicalLineages") ? { physicalLineages: stringMap("physicalLineages") } : {}),
    ...(physicalMaintenance
      ? { physicalMaintenance: new Map(Object.entries(physicalMaintenance) as [string, number][]) }
      : {}),
  };

  assertDigest(encoder.encode(json(payload(manifest))), parsed.checksum);

  return manifest;
}

export function encodeManifest(manifest: Manifest): Uint8Array {
  const data: AtomicControlHead = {
    format: 1,
    controlRevision: randomUUID(),
    dataGeneration: manifest.transactionId || "initial",
    manifest: JSON.parse(decoder.decode(encodeDataManifest(manifest))),
    lockRoot: null,
    leaseRoot: null,
    fencingSequence: "0",
    outcomeRoot: null,
  };
  return encodeControlHead(data);
}

export function decodeControlHead(bytes: Uint8Array): AtomicControlHead {
  if (bytes.byteLength > MAX_MANIFEST_BYTES) throw new Error("Duraxis manifest exceeds size limit");

  const parsed: unknown = JSON.parse(decoder.decode(bytes));

  if (!isRecord(parsed)) throw new Error("Invalid Duraxis manifest");

  if (
    Object.keys(parsed).sort().join(",") !==
      "checksum,controlRevision,dataGeneration,fencingSequence,format,identity,leaseRoot,lockRoot,manifest,outcomeRoot" ||
    parsed.identity !== "duraxis.stable.control" ||
    parsed.format !== 1
  )
    throw new Error("Invalid Duraxis manifest layout");

  if (
    typeof parsed.controlRevision !== "string" ||
    !TRANSACTION_ID.test(parsed.controlRevision) ||
    typeof parsed.dataGeneration !== "string" ||
    !isRecord(parsed.manifest) ||
    typeof parsed.checksum !== "string"
  )
    throw new Error("Invalid control head metadata");

  const data = {
    identity: "duraxis.stable.control",
    format: 1,
    controlRevision: parsed.controlRevision,
    dataGeneration: parsed.dataGeneration,
    manifest: parsed.manifest,
    lockRoot: parsed.lockRoot,
    leaseRoot: parsed.leaseRoot,
    fencingSequence: parsed.fencingSequence,
    outcomeRoot: parsed.outcomeRoot,
  };

  assertDigest(encoder.encode(json(data)), parsed.checksum);

  const manifest = decodeDataManifest(encoder.encode(json(parsed.manifest)));

  if (parsed.dataGeneration !== (manifest.transactionId || "initial"))
    throw new Error("Control data generation mismatch");

  return data as AtomicControlHead;
}

export function encodeControlHead(head: AtomicControlHead): Uint8Array {
  if (head.format !== 1 || !TRANSACTION_ID.test(head.controlRevision))
    throw new Error("Invalid control head metadata");

  const manifest = decodeDataManifest(encoder.encode(json(head.manifest)));

  if (head.dataGeneration !== (manifest.transactionId || "initial"))
    throw new Error("Control data generation mismatch");

  const data = {
    identity: "duraxis.stable.control",
    format: 1,
    controlRevision: head.controlRevision,
    dataGeneration: head.dataGeneration,
    manifest: head.manifest,
    lockRoot: head.lockRoot,
    leaseRoot: head.leaseRoot,
    fencingSequence: head.fencingSequence,
    outcomeRoot: head.outcomeRoot,
  };

  const checksum = sha256(encoder.encode(json(data)));
  const bytes = encoder.encode(json({ ...data, checksum }));

  if (bytes.byteLength > MAX_MANIFEST_BYTES) throw new Error("Duraxis manifest exceeds size limit");

  return bytes;
}

export function decodeManifest(bytes: Uint8Array): Manifest {
  const head = decodeControlHead(bytes);
  return decodeDataManifest(encoder.encode(json(head.manifest)));
}
