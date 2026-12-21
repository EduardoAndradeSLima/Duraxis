import type {
  AtomicControlHead,
  CommitRecord,
  DurableOutcome,
  IdempotencyLedger,
  Manifest,
  OwnershipLease,
  OwnershipLock,
} from "../../../../commit/metadata-models.js";
import {
  TRANSACTION_ID,
  validateControlOwnership,
  validateManifest,
} from "../../../../commit/metadata-validation.js";
import { validateOwnership } from "../../../../concurrency/ownership-validation.js";
import { restoreStatisticsEntries } from "../../../../query/statistics/persisted-statistics-validation.js";
import type { PersistedStatistics } from "../../../../query/statistics/statistics.types.js";
import type { MetadataCodec } from "../../../contracts/physical-codec.js";
import type { MetadataStorageStrategy } from "../../../contracts/metadata-storage-strategy.js";
import type { PhysicalReferenceStrategy } from "../../../contracts/physical-reference-strategy.js";
import { decodeManifestSemantic } from "../../../codecs/shared/manifest.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;

export function createClassicMetadata(
  references: PhysicalReferenceStrategy,
  codec: MetadataCodec,
  codecIdentity = "json-v1",
): MetadataStorageStrategy {
  const builtinCompatible = new Set(["cpse-json-segmented-v1"]);

  function identity(value: Manifest): Manifest {
    if (value.physicalCodecIdentity === undefined) {
      if (!builtinCompatible.has(codecIdentity))
        throw new Error("Persisted physical codec identity is missing");
      return value;
    }
    if (
      value.physicalCodecIdentity !== codecIdentity &&
      !(builtinCompatible.has(value.physicalCodecIdentity) && builtinCompatible.has(codecIdentity))
    )
      throw new Error("Physical codec identity does not match persisted database");
    return value;
  }

  function persisted(value: Manifest): Manifest {
    validateManifest(value, references);
    return builtinCompatible.has(codecIdentity)
      ? value
      : { ...value, physicalCodecIdentity: codecIdentity };
  }

  function decodeCommit(bytes: Uint8Array): CommitRecord {
    const value = codec.commits.decode(bytes, { scope: "global" });
    if (
      value.format !== 1 ||
      typeof value.transactionId !== "string" ||
      !UUID.test(value.transactionId) ||
      (value.previous !== null && typeof value.previous !== "string")
    )
      throw new Error("Invalid commit record");
    if (value.previous !== null) references.validateCommitKey(value.previous);
    return value;
  }

  return Object.freeze<MetadataStorageStrategy>({
    encodeMigration(value) {
      return codec.migrations.encode(value, { scope: "global" });
    },
    decodeMigration(bytes) {
      return codec.migrations.decode(bytes, { scope: "global" });
    },
    maxManifestBytes: Math.min(MAX_MANIFEST_BYTES, codec.maxBytes),
    decodeIdempotency(bytes) {
      return codec.idempotency.decode(bytes, { scope: "global" });
    },
    encodeIdempotency(value) {
      return codec.idempotency.encode(value, { scope: "global" });
    },
    decodeSequences(bytes) {
      return codec.sequences.decode(bytes, { scope: "global" });
    },
    encodeSequences(value) {
      return codec.sequences.encode(value, { scope: "global" });
    },
    encodeOwnership(value: OwnershipLock | OwnershipLease, lease) {
      if (lease) {
        validateOwnership(value, true);
        return codec.leases.encode(value, { scope: "global" });
      }
      validateOwnership(value, false);
      return codec.locks.encode(value, { scope: "global" });
    },
    decodeOwnership(bytes, lease) {
      const value = lease
        ? codec.leases.decode(bytes, { scope: "global" })
        : codec.locks.decode(bytes, { scope: "global" });
      validateOwnership(value, lease);
      return value;
    },
    encodeOutcome(id, status) {
      if (!UUID.test(id) || (status !== "committed" && status !== "not_committed"))
        throw new Error("Invalid transaction outcome");
      return codec.outcomes.encode({ id, status }, { scope: "global" });
    },
    decodeOutcome(bytes, id): DurableOutcome {
      const value = codec.outcomes.decode(bytes, id, { scope: "global" });
      if (
        value.id !== id ||
        !UUID.test(id) ||
        (value.status !== "committed" && value.status !== "not_committed")
      )
        throw new Error("Transaction outcome identity mismatch");
      return value.status;
    },
    encodeManifest(value: Manifest) {
      validateManifest(value, references);
      return codec.manifests.encode(persisted(value), { scope: "global" });
    },
    decodeManifest(bytes) {
      const value = identity(codec.manifests.decode(bytes, { scope: "global" }));
      validateManifest(value, references);
      return value;
    },
    manifestFromControlHead(value: AtomicControlHead) {
      validateControlOwnership(value, references);
      const decoded = identity(decodeManifestSemantic(value.manifest));
      validateManifest(decoded, references);
      return decoded;
    },
    encodeControlHead(value) {
      validateControlOwnership(value, references);
      const decoded = decodeManifestSemantic(value.manifest),
        physical = persisted(decoded);
      return codec.controlHeads.encode(
        {
          ...value,
          manifest: {
            ...value.manifest,
            ...(physical.physicalCodecIdentity
              ? { codecIdentity: physical.physicalCodecIdentity }
              : {}),
          },
        },
        { scope: "global" },
      );
    },
    decodeControlHead(bytes) {
      const value = codec.controlHeads.decode(bytes, { scope: "global" });
      validateControlOwnership(value, references);
      validateManifest(identity(decodeManifestSemantic(value.manifest)), references);
      return value;
    },
    encodeCommitRecord(value) {
      if (value.format !== 1 || !UUID.test(value.transactionId))
        throw new Error("Unsupported commit record format");
      if (value.previous !== null) references.validateCommitKey(value.previous);
      return codec.commits.encode(value, { scope: "global" });
    },
    decodeCommitRecord(bytes, key) {
      if (bytes.byteLength > 2048) throw new Error("Commit record too large");
      const value = decodeCommit(bytes);
      if (references.commitKey(value.transactionId, bytes) !== key)
        throw new Error("Commit record identity mismatch");
      return value;
    },
    encodeStatistics(value: readonly PersistedStatistics[]) {
      return codec.statistics.encode({ entries: value, physical: null }, { scope: "global" });
    },
    decodeStatistics(bytes, catalog) {
      const { entries } = codec.statistics.decode(bytes, { scope: "global" });
      return restoreStatisticsEntries(entries, catalog);
    },
  });
}
