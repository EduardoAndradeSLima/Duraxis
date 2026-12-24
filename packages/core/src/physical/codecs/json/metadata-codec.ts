import type {
  MetadataCodec,
  MetadataContext,
  MetadataFamilyCodec,
  OutcomeMetadata,
  PersistedIndexPolicy,
} from "../../contracts/physical-codec.js";
import type { StatisticsMetadata } from "../../../query/statistics/statistics.types.js";
import type {
  Manifest,
  AtomicControlHead,
  CommitRecord,
  IdempotencyLedger,
  OwnershipLock,
  OwnershipLease,
  PhysicalMigrationProgress,
} from "../../../commit/metadata-models.js";
import { TRANSACTION_ID } from "../../../commit/metadata-validation.js";
import { validateOwnership } from "../../../concurrency/ownership-validation.js";
import {
  encodeManifest,
  decodeManifest,
  encodeControlHead,
  decodeControlHead,
} from "./metadata/manifest-format.js";
import { encodeCommitRecord, decodeCommitRecord } from "./metadata/commit-format.js";
import { encodeStatistics, decodeStatisticsEntries } from "./metadata/statistics-format.js";
import { encodeOwnership, decodeOwnership } from "./metadata/ownership-format.js";
import { encodeOutcome, decodeOutcome } from "./metadata/outcome-format.js";
import {
  compactStatistics,
  compactStatisticsEntries,
  validatePhysicalStatistics,
} from "../shared/statistics.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function json(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

function parse(bytes: Uint8Array): unknown {
  return JSON.parse(decoder.decode(bytes)) as unknown;
}

function encodeOutcomeMetadata(value: OutcomeMetadata, context: MetadataContext): Uint8Array {
  if (!value.id || (value.status !== "committed" && value.status !== "not_committed"))
    throw new Error("Invalid transaction outcome metadata");
  return context.scope === "namespace"
    ? json([context.namespace, [value.id, value.status === "committed" ? 1 : 0]])
    : encodeOutcome(value.id, value.status);
}

function decodeOutcomeMetadata(
  bytes: Uint8Array,
  expectedIdentity: string,
  context: MetadataContext,
): OutcomeMetadata {
  if (context.scope === "global")
    return {
      id: expectedIdentity,
      status: decodeOutcome(bytes, expectedIdentity) as Exclude<
        OutcomeMetadata["status"],
        "unknown"
      >,
    };
  let value: unknown;
  try {
    value = parse(bytes);
  } catch (cause) {
    throw new Error("Transaction outcome identity mismatch", { cause });
  }
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    value[0] !== context.namespace ||
    !Array.isArray(value[1]) ||
    value[1].length !== 2 ||
    value[1][0] !== expectedIdentity ||
    (value[1][1] !== 0 && value[1][1] !== 1)
  )
    throw new Error("Transaction outcome identity mismatch");
  return {
    id: expectedIdentity,
    status: value[1][1] === 1 ? "committed" : "not_committed",
  };
}

const commits = Object.freeze({
  encode(value: CommitRecord, context: MetadataContext): Uint8Array {
    if (context.scope === "namespace")
      return json([context.namespace, [value.transactionId, value.previous]]);
    return encodeCommitRecord(value);
  },
  decode(bytes: Uint8Array, context: MetadataContext): CommitRecord {
    if (context.scope === "global") {
      const value = decodeCommitRecord(bytes);
      return { format: 1, transactionId: value.transactionId, previous: value.previous };
    }
    let value: unknown;
    try {
      value = parse(bytes);
    } catch (cause) {
      throw new Error("Invalid namespaced commit metadata", { cause });
    }
    if (
      !Array.isArray(value) ||
      value.length !== 2 ||
      value[0] !== context.namespace ||
      !Array.isArray(value[1]) ||
      value[1].length !== 2 ||
      typeof value[1][0] !== "string" ||
      (value[1][1] !== null && typeof value[1][1] !== "string")
    )
      throw new Error("Invalid namespaced commit metadata");
    return { format: 1, transactionId: value[1][0], previous: value[1][1] };
  },
});

const sequences: MetadataFamilyCodec<Readonly<Record<string, number>>> = Object.freeze({
  encode(value: Readonly<Record<string, number>>, context: MetadataContext) {
    validateSequences(value);
    return json(context.scope === "namespace" ? [context.namespace, value] : value);
  },
  decode(bytes: Uint8Array, context: MetadataContext) {
    let value: unknown;
    try {
      value = parse(bytes);
    } catch (cause) {
      throw new Error("Invalid sequences metadata", { cause });
    }
    if (context.scope === "namespace") {
      if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
        throw new Error("Foreign namespaced sequences metadata");
      value = value[1];
    }
    validateSequences(value);
    return value as Record<string, number>;
  },
});

const idempotency: MetadataFamilyCodec<IdempotencyLedger> = Object.freeze({
  encode(value: IdempotencyLedger, context: MetadataContext) {
    validateIdempotency(value);
    return json(context.scope === "namespace" ? [context.namespace, value] : value);
  },
  decode(bytes: Uint8Array, context: MetadataContext) {
    let value: unknown;
    try {
      value = parse(bytes);
    } catch (cause) {
      throw new Error("Invalid idempotency metadata", { cause });
    }
    if (context.scope === "namespace") {
      if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
        throw new Error("Foreign namespaced idempotency metadata");
      value = value[1];
    }
    validateIdempotency(value);
    return value;
  },
});

const locks: MetadataFamilyCodec<OwnershipLock> = Object.freeze({
  encode(value: OwnershipLock, context: MetadataContext) {
    validateLock(value);
    return context.scope === "namespace"
      ? json([context.namespace, value])
      : encodeOwnership(value, false);
  },
  decode(bytes: Uint8Array, context: MetadataContext) {
    let value: unknown;
    if (context.scope === "global") value = decodeOwnership(bytes, false);
    else {
      try {
        value = parse(bytes);
      } catch (cause) {
        throw new Error("Invalid namespaced lock metadata", { cause });
      }
      if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
        throw new Error("Foreign namespaced lock metadata");
      value = value[1];
    }
    validateLock(value);
    return { ownerId: value.ownerId, fencingToken: value.fencingToken };
  },
});

const leases: MetadataFamilyCodec<OwnershipLease> = Object.freeze({
  encode(value: OwnershipLease, context: MetadataContext) {
    validateOwnership(value, true);
    return context.scope === "namespace"
      ? json([context.namespace, value])
      : encodeOwnership(value, true);
  },
  decode(bytes: Uint8Array, context: MetadataContext) {
    let value: unknown;
    if (context.scope === "global") value = decodeOwnership(bytes, true);
    else {
      try {
        value = parse(bytes);
      } catch (cause) {
        throw new Error("Invalid namespaced lease metadata", { cause });
      }
      if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
        throw new Error("Foreign namespaced lease metadata");
      value = value[1];
    }
    validateOwnership(value, true);
    return value;
  },
});

const migrations: MetadataFamilyCodec<PhysicalMigrationProgress> = Object.freeze({
  encode(value: PhysicalMigrationProgress, context: MetadataContext) {
    validateMigration(value);
    return context.scope === "namespace"
      ? json([context.namespace, value])
      : json({ identity: "duraxis.physical-migration", format: 1, value });
  },
  decode(bytes: Uint8Array, context: MetadataContext) {
    let value: unknown;
    try {
      value = parse(bytes);
    } catch (cause) {
      throw new Error("Invalid physical migration progress", { cause });
    }
    if (context.scope === "namespace") {
      if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
        throw new Error("Foreign namespaced physical migration progress");
      value = value[1];
    } else {
      if (
        !value ||
        typeof value !== "object" ||
        (value as Record<string, unknown>).identity !== "duraxis.physical-migration" ||
        (value as Record<string, unknown>).format !== 1
      )
        throw new Error("Invalid physical migration progress");
      value = (value as Record<string, unknown>).value;
    }
    validateMigration(value);
    return value;
  },
});

const indexPolicies: MetadataFamilyCodec<PersistedIndexPolicy> = Object.freeze({
  encode(value: PersistedIndexPolicy, context: MetadataContext) {
    validateIndexPolicy(value);
    const payload = [value.maxKeys, value.maxNodeBytes];
    return json(context.scope === "namespace" ? [context.namespace, payload] : payload);
  },
  decode(bytes: Uint8Array, context: MetadataContext) {
    let value: unknown;
    try {
      value = parse(bytes);
    } catch (cause) {
      throw new Error("Invalid index policy metadata", { cause });
    }
    if (context.scope === "namespace") {
      if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
        throw new Error("Foreign namespaced index policy metadata");
      value = value[1];
    }
    if (
      !Array.isArray(value) ||
      value.length !== 2 ||
      typeof value[0] !== "number" ||
      typeof value[1] !== "number"
    )
      throw new Error("Invalid index policy metadata");
    const policy = { maxKeys: value[0], maxNodeBytes: value[1] };
    validateIndexPolicy(policy);
    return policy;
  },
});

const statistics: MetadataFamilyCodec<StatisticsMetadata> = Object.freeze({
  encode(value: StatisticsMetadata, context: MetadataContext) {
    if (!Array.isArray(value.entries) || value.entries.length > 1024)
      throw new Error("Invalid statistics metadata");
    if (value.physical !== null) validatePhysicalStatistics(value.physical);
    if (context.scope === "global") {
      if (value.physical !== null)
        throw new Error("Global statistics cannot contain physical state");
      return encodeStatistics(value.entries);
    }
    return json([
      context.namespace,
      { entries: compactStatistics(value.entries), physical: value.physical },
    ]);
  },
  decode(bytes: Uint8Array, context: MetadataContext) {
    if (context.scope === "global")
      return { entries: compactStatisticsEntries(decodeStatisticsEntries(bytes)), physical: null };
    let value: unknown;
    try {
      value = parse(bytes);
    } catch (cause) {
      throw new Error("Invalid namespaced statistics metadata", { cause });
    }
    if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
      throw new Error("Foreign namespaced statistics metadata");
    const payload = value[1];
    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      !Array.isArray((payload as { entries?: unknown }).entries) ||
      (payload as { entries: unknown[] }).entries.length > 1024 ||
      !Object.hasOwn(payload, "physical")
    )
      throw new Error("Invalid namespaced statistics metadata");
    const entries = compactStatisticsEntries((payload as { entries: unknown[] }).entries),
      physical = (payload as { physical: unknown }).physical;
    if (physical !== null) validatePhysicalStatistics(physical);
    return { entries, physical };
  },
});

const manifests: MetadataFamilyCodec<Manifest> = Object.freeze({
  encode(value: Manifest, context: MetadataContext) {
    if (context.scope !== "global") throw new Error("Manifests are persisted in the global scope");
    return encodeManifest(value);
  },
  decode(bytes: Uint8Array, context: MetadataContext) {
    if (context.scope !== "global") throw new Error("Manifests are persisted in the global scope");
    return decodeManifest(bytes);
  },
});

const controlHeads: MetadataFamilyCodec<AtomicControlHead> = Object.freeze({
  encode(value: AtomicControlHead, context: MetadataContext) {
    if (context.scope === "global") return encodeControlHead(value);
    validateControlHead(value);
    return json([context.namespace, value]);
  },
  decode(bytes: Uint8Array, context: MetadataContext) {
    if (context.scope === "global") return decodeControlHead(bytes);
    let value: unknown;
    try {
      value = parse(bytes);
    } catch (cause) {
      throw new Error("Invalid namespaced control head metadata", { cause });
    }
    if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
      throw new Error("Foreign namespaced control head metadata");
    validateControlHead(value[1]);
    return value[1];
  },
});

function validateControlHead(value: unknown): asserts value is AtomicControlHead {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (value as AtomicControlHead).format !== 1 ||
    typeof (value as AtomicControlHead).controlRevision !== "string" ||
    typeof (value as AtomicControlHead).dataGeneration !== "string" ||
    !(
      (value as AtomicControlHead).manifest &&
      typeof (value as AtomicControlHead).manifest === "object"
    ) ||
    ((value as AtomicControlHead).lockRoot !== null &&
      typeof (value as AtomicControlHead).lockRoot !== "string") ||
    ((value as AtomicControlHead).leaseRoot !== null &&
      typeof (value as AtomicControlHead).leaseRoot !== "string") ||
    typeof (value as AtomicControlHead).fencingSequence !== "string" ||
    ((value as AtomicControlHead).outcomeRoot !== null &&
      typeof (value as AtomicControlHead).outcomeRoot !== "string")
  )
    throw new Error("Invalid control head metadata");
}

function validateIndexPolicy(value: PersistedIndexPolicy): void {
  if (
    !Number.isSafeInteger(value.maxKeys) ||
    value.maxKeys < 3 ||
    value.maxKeys > 4096 ||
    !Number.isSafeInteger(value.maxNodeBytes) ||
    value.maxNodeBytes < 256 ||
    value.maxNodeBytes > 1024 * 1024
  )
    throw new Error("Invalid index policy metadata");
}

function validateMigration(value: unknown): asserts value is PhysicalMigrationProgress {
  const phases = new Set([
    "copy",
    "raw",
    "administration",
    "verify-source",
    "verify-target",
    "ready",
    "cutover",
  ]);
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof (value as PhysicalMigrationProgress).source !== "string" ||
    typeof (value as PhysicalMigrationProgress).sourceGeneration !== "string" ||
    typeof (value as PhysicalMigrationProgress).schemas !== "string" ||
    typeof (value as PhysicalMigrationProgress).targetEngine !== "string" ||
    !phases.has((value as PhysicalMigrationProgress).phase) ||
    !Number.isSafeInteger((value as PhysicalMigrationProgress).position) ||
    (value as PhysicalMigrationProgress).position < 0 ||
    ((value as PhysicalMigrationProgress).cursor !== null &&
      typeof (value as PhysicalMigrationProgress).cursor !== "string") ||
    !Number.isSafeInteger((value as PhysicalMigrationProgress).records) ||
    (value as PhysicalMigrationProgress).records < 0 ||
    typeof (value as PhysicalMigrationProgress).destinationGeneration !== "string"
  )
    throw new Error("Invalid physical migration progress");
}

function validateLock(value: unknown): asserts value is OwnershipLock {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof (value as OwnershipLock).ownerId !== "string" ||
    !TRANSACTION_ID.test((value as OwnershipLock).ownerId) ||
    typeof (value as OwnershipLock).fencingToken !== "string" ||
    !/^[1-9][0-9]*$/.test((value as OwnershipLock).fencingToken)
  )
    throw new Error("Invalid lock metadata");
}

function validateIdempotency(value: unknown): asserts value is IdempotencyLedger {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid idempotency metadata");
  for (const entry of Object.values(value)) {
    if (
      !entry ||
      typeof entry !== "object" ||
      !TRANSACTION_ID.test(entry.id) ||
      !Number.isSafeInteger(entry.expires) ||
      entry.expires < 0
    )
      throw new Error("Invalid idempotency metadata");
  }
}

function validateSequences(value: unknown): asserts value is Readonly<Record<string, number>> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.values(value).some(
      (counter) => typeof counter !== "number" || !Number.isSafeInteger(counter) || counter < 0,
    )
  )
    throw new Error("Invalid sequences metadata");
}

export const jsonMetadataCodec: MetadataCodec = Object.freeze<MetadataCodec>({
  maxBytes: 16 * 1024 * 1024,
  outcomes: Object.freeze({ encode: encodeOutcomeMetadata, decode: decodeOutcomeMetadata }),
  commits,
  sequences,
  idempotency,
  locks,
  leases,
  migrations,
  indexPolicies,
  statistics,
  manifests,
  controlHeads,
});
