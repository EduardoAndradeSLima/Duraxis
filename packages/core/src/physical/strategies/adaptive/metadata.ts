import { randomUUID } from "node:crypto";
import type { MetadataStorageStrategy } from "../../contracts/metadata-storage-strategy.js";
import type { PhysicalReferenceStrategy } from "../../contracts/physical-reference-strategy.js";
import type {
  Manifest,
  AtomicControlHead,
  IdempotencyLedger,
  CommitRecord,
} from "../../../commit/metadata-models.js";
import {
  TRANSACTION_ID,
  validateManifest,
  validateControlOwnership,
} from "../../../commit/metadata-validation.js";
import { validateOwnership } from "../../../concurrency/ownership-validation.js";
import {
  normalizeCollection,
  type CollectionDefinition,
} from "../../../catalog/collection-schema-model.js";
import { restoreStatisticsEntries } from "../../../query/statistics/persisted-statistics-validation.js";
import { storageNamespace } from "../../../security/storage-namespace.js";
import type {
  PersistedStatistics,
  PhysicalStatisticsSnapshot,
} from "../../../query/statistics/statistics.types.js";
import type { IndexPagePolicy } from "../../contracts/index-storage-strategy.js";
import type { MetadataCodec } from "../../contracts/physical-codec.js";
import { sha256 } from "../../../integrity/integrity.js";

function record(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid APSE metadata object");
}

function shape(value: Record<string, unknown>, fields: readonly string[]): void {
  if (Object.keys(value).sort().join() !== [...fields].sort().join())
    throw new Error("Invalid APSE metadata shape");
}

const number = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function validateIndexPolicy(value: { maxKeys: number; maxNodeBytes: number }): IndexPagePolicy {
  if (
    !Number.isSafeInteger(value.maxKeys) ||
    value.maxKeys < 3 ||
    value.maxKeys > 4096 ||
    !Number.isSafeInteger(value.maxNodeBytes) ||
    value.maxNodeBytes < 256 ||
    value.maxNodeBytes > 1024 * 1024
  )
    throw new Error("Invalid APSE index policy");
  return { maxKeys: value.maxKeys, maxNodeBytes: value.maxNodeBytes };
}

export function createAdaptiveMetadata(
  namespace: string,
  references: PhysicalReferenceStrategy,
  physical?: {
    snapshot(): PhysicalStatisticsSnapshot;
    restore(value: PhysicalStatisticsSnapshot | null): void;
  },
  options: {
    readonly requiresLayouts?: boolean;
    readonly codecIdentity?: string;
    readonly legacyCodecIdentity?: string;
  } = {},
  codec?: MetadataCodec,
) {
  storageNamespace(namespace);
  if (!codec) throw new TypeError("APSE metadata requires an injected metadata codec");
  if (!Number.isSafeInteger(codec.maxBytes) || codec.maxBytes < 1)
    throw new TypeError("Physical metadata codec must declare a valid size limit");
  const metadataCodec = codec;

  function manifestData(manifest: Manifest): Record<string, unknown> {
    validateManifest(manifest, references);

    return {
      format: 1,
      transactionId: manifest.transactionId,
      commitHead: manifest.commitHead,
      primaryRoot: manifest.primaryRoot,
      indexRoots: Object.fromEntries(manifest.indexRoots),
      catalog: Object.fromEntries(
        [...manifest.catalog].map(([name, schema]) => [name, normalizeCollection(schema)]),
      ),
      layouts: Object.fromEntries(
        options.requiresLayouts === false ? [] : (manifest.physicalLayouts ?? []),
      ),
      lineages: Object.fromEntries(manifest.physicalLineages ?? []),
      maintenance: Object.fromEntries(manifest.physicalMaintenance ?? []),
      ...(options.codecIdentity ? { codecIdentity: options.codecIdentity } : {}),
    };
  }

  function manifestValue(value: unknown): Manifest {
    record(value);
    const fields = [
      "format",
      "transactionId",
      "commitHead",
      "primaryRoot",
      "indexRoots",
      "catalog",
      "layouts",
      "lineages",
      "maintenance",
    ];
    if (Object.hasOwn(value, "codecIdentity")) fields.push("codecIdentity");
    shape(value, fields);

    if (
      value.format !== 1 ||
      typeof value.transactionId !== "string" ||
      (value.commitHead !== null && typeof value.commitHead !== "string") ||
      (value.primaryRoot !== null && typeof value.primaryRoot !== "string")
    )
      throw new Error("Invalid APSE manifest metadata");

    record(value.indexRoots);
    record(value.catalog);
    record(value.layouts);
    record(value.lineages);
    record(value.maintenance);

    const physicalMaintenance = new Map<string, number>();

    for (const [name, time] of Object.entries(value.maintenance)) {
      if (!number(time)) throw new Error("Invalid physical maintenance timestamp");
      physicalMaintenance.set(name, time);
    }

    const physicalLineages = new Map<string, string>();

    for (const [name, lineage] of Object.entries(value.lineages)) {
      if (typeof lineage !== "string" || !TRANSACTION_ID.test(lineage))
        throw new Error("Invalid APSE collection lineage");

      physicalLineages.set(name, lineage);
    }

    const physicalLayouts = new Map<string, string>();

    for (const [name, reference] of Object.entries(value.layouts)) {
      if (
        typeof reference !== "string" ||
        !reference.startsWith(`${namespace}/adaptive/v1/layouts/`) ||
        !/^[A-Za-z0-9_-]{43}$/.test(reference.slice(`${namespace}/adaptive/v1/layouts/`.length))
      )
        throw new Error("Invalid APSE layout binding");

      references.validateAuxiliary!(reference);
      physicalLayouts.set(name, reference);
    }

    const indexRoots = new Map<string, string | null>();

    for (const [name, root] of Object.entries(value.indexRoots)) {
      if (root !== null && typeof root !== "string") throw new Error("Invalid APSE index root");
      indexRoots.set(name, root);
    }

    const catalog = new Map<string, CollectionDefinition>();

    for (const [name, schema] of Object.entries(value.catalog)) {
      record(schema);
      catalog.set(name, normalizeCollection(schema as unknown as CollectionDefinition));
    }

    const manifest: Manifest = {
      format: 1,
      transactionId: value.transactionId,
      commitHead: value.commitHead,
      primaryRoot: value.primaryRoot,
      indexRoots,
      catalog,
      ...(typeof value.codecIdentity === "string"
        ? { physicalCodecIdentity: value.codecIdentity }
        : {}),
      ...(physicalLayouts.size ? { physicalLayouts } : {}),
      ...(physicalLineages.size ? { physicalLineages } : {}),
      ...(physicalMaintenance.size ? { physicalMaintenance } : {}),
    };

    validateManifest(manifest, references);

    for (const name of physicalMaintenance.keys())
      if (
        name !== "primary" &&
        !indexRoots.has(name) &&
        !(name.startsWith("record-layout:") && catalog.has(name.slice("record-layout:".length)))
      )
        throw new Error("Undeclared APSE physical maintenance binding");

    for (const name of catalog.keys())
      if (
        (options.requiresLayouts !== false && !physicalLayouts.has(name)) ||
        !physicalLineages.has(name)
      )
        throw new Error("Missing APSE physical catalog binding");

    if (value.codecIdentity !== undefined) {
      if (options.codecIdentity !== undefined && value.codecIdentity !== options.codecIdentity)
        throw new Error("Physical codec identity does not match persisted catalog");
    } else if (options.requiresLayouts === false) {
      // Accept catalogs written by the earlier experimental synthetic-layout adapter.
      for (const [name, schema] of catalog) {
        const expected = references.layoutKey!(
          sha256(
            Buffer.from(JSON.stringify([options.legacyCodecIdentity, normalizeCollection(schema)])),
          ),
        );
        if (physicalLayouts.get(name) !== expected)
          throw new Error("Physical codec identity does not match persisted catalog");
      }
    } else if (options.codecIdentity !== undefined && options.codecIdentity !== "binary-v1") {
      // Existing DBF1 catalogs predate the optional identity field. Their format
      // identity is fixed; new layout-backed codecs must not claim them implicitly.
      throw new Error("Persisted physical codec identity is missing");
    }

    for (const name of [...physicalLayouts.keys(), ...physicalLineages.keys()])
      if (!catalog.has(name)) throw new Error("Undeclared APSE physical catalog binding");

    return manifest;
  }

  function validateHead(value: unknown): { head: AtomicControlHead; manifest: Manifest } {
    record(value);

    shape(value, [
      "engine",
      "engineVersion",
      "format",
      "controlRevision",
      "dataGeneration",
      "manifest",
      "lockRoot",
      "leaseRoot",
      "fencingSequence",
      "outcomeRoot",
    ]);

    if (
      value.engine !== "adaptive" ||
      value.engineVersion !== 1 ||
      value.format !== 1 ||
      typeof value.controlRevision !== "string" ||
      !TRANSACTION_ID.test(value.controlRevision) ||
      typeof value.dataGeneration !== "string"
    )
      throw new Error("Incompatible APSE engine identity/version");

    const rawManifest = value.manifest;
    record(rawManifest);
    if (
      (value.lockRoot !== null && typeof value.lockRoot !== "string") ||
      (value.leaseRoot !== null && typeof value.leaseRoot !== "string") ||
      (value.outcomeRoot !== null && typeof value.outcomeRoot !== "string") ||
      typeof value.fencingSequence !== "string"
    )
      throw new Error("Invalid APSE transaction ownership metadata");

    const head: AtomicControlHead = {
      format: value.format,
      controlRevision: value.controlRevision,
      dataGeneration: value.dataGeneration,
      manifest: rawManifest,
      lockRoot: value.lockRoot,
      leaseRoot: value.leaseRoot,
      fencingSequence: value.fencingSequence,
      outcomeRoot: value.outcomeRoot,
    };

    validateControlOwnership(head, references);

    const manifest = manifestValue(value.manifest);

    if (value.dataGeneration !== (manifest.transactionId || "initial"))
      throw new Error("APSE data generation mismatch");

    return { head, manifest };
  }

  function sequences(value: unknown): Record<string, number> {
    record(value);

    for (const counter of Object.values(value))
      if (!number(counter)) throw new Error("Invalid APSE sequence counter");

    return value as Record<string, number>;
  }

  function idempotency(value: unknown): IdempotencyLedger {
    record(value);

    for (const entry of Object.values(value)) {
      record(entry);
      shape(entry, ["id", "expires"]);

      if (typeof entry.id !== "string" || !TRANSACTION_ID.test(entry.id) || !number(entry.expires))
        throw new Error("Invalid APSE idempotency entry");
    }

    return value as IdempotencyLedger;
  }

  function commit(value: unknown): CommitRecord {
    if (
      !Array.isArray(value) ||
      value.length !== 2 ||
      typeof value[0] !== "string" ||
      !TRANSACTION_ID.test(value[0]) ||
      (value[1] !== null && typeof value[1] !== "string")
    )
      throw new Error("Invalid APSE commit record");

    if (value[1] !== null) references.validateCommitKey(value[1]);

    return { format: 1, transactionId: value[0], previous: value[1] };
  }

  const metadata: MetadataStorageStrategy & {
    encodeSequences(value: Readonly<Record<string, number>>): Uint8Array;
    encodeIndexPolicy(value: IndexPagePolicy): Uint8Array;
    decodeIndexPolicy(bytes: Uint8Array): IndexPagePolicy;
  } = {
    encodeMigration(value) {
      return metadataCodec.migrations.encode(value, { scope: "namespace", namespace });
    },
    decodeMigration(bytes) {
      return metadataCodec.migrations.decode(bytes, { scope: "namespace", namespace });
    },
    maxManifestBytes: metadataCodec.maxBytes,
    encodeManifest(manifest) {
      return this.encodeControlHead({
        format: 1,
        controlRevision: randomUUID(),
        dataGeneration: manifest.transactionId || "initial",
        manifest: manifestData(manifest),
        lockRoot: null,
        leaseRoot: null,
        fencingSequence: "0",
        outcomeRoot: null,
      });
    },
    decodeManifest(bytes) {
      return validateHead(
        metadataCodec.controlHeads.decode(bytes, { scope: "namespace", namespace }),
      ).manifest;
    },
    manifestFromControlHead(head) {
      const value = validateHead({ ...head, engine: "adaptive", engineVersion: 1 });
      return value.manifest;
    },
    encodeControlHead(head) {
      const value = { ...head, engine: "adaptive", engineVersion: 1 };
      validateHead(value);
      return metadataCodec.controlHeads.encode(value, { scope: "namespace", namespace });
    },
    decodeControlHead(bytes) {
      let value: AtomicControlHead;
      try {
        value = metadataCodec.controlHeads.decode(bytes, { scope: "namespace", namespace });
      } catch (cause) {
        throw new Error("Persisted metadata is incompatible with the selected physical codec", {
          cause,
        });
      }
      return validateHead(value).head;
    },
    encodeCommitRecord(value) {
      if (value.format !== 1) throw new Error("Invalid APSE commit format");

      const tuple = [value.transactionId, value.previous];

      commit(tuple);

      return metadataCodec.commits.encode(value, { scope: "namespace", namespace });
    },
    decodeCommitRecord(bytes, key) {
      if (bytes.length > 2048) throw new Error("APSE commit record too large");

      const value = metadataCodec.commits.decode(bytes, { scope: "namespace", namespace });
      commit([value.transactionId, value.previous]);

      if (references.commitKey(value.transactionId, bytes) !== key)
        throw new Error("APSE commit identity mismatch");

      return value;
    },
    encodeOwnership(value, lease) {
      if (lease) {
        validateOwnership(value, true);
        return metadataCodec.leases.encode(value, { scope: "namespace", namespace });
      }
      validateOwnership(value, false);
      return metadataCodec.locks.encode(value, { scope: "namespace", namespace });
    },
    decodeOwnership(bytes, lease) {
      const value = lease
        ? metadataCodec.leases.decode(bytes, { scope: "namespace", namespace })
        : metadataCodec.locks.decode(bytes, { scope: "namespace", namespace });

      validateOwnership(value, lease);

      return value;
    },
    encodeOutcome(id, status) {
      if (!TRANSACTION_ID.test(id) || (status !== "committed" && status !== "not_committed"))
        throw new Error("Invalid APSE outcome");

      return metadataCodec.outcomes.encode({ id, status }, { scope: "namespace", namespace });
    },
    decodeOutcome(bytes, id) {
      if (!TRANSACTION_ID.test(id)) throw new Error("APSE outcome identity mismatch");
      return metadataCodec.outcomes.decode(bytes, id, { scope: "namespace", namespace }).status;
    },
    encodeIdempotency(value) {
      return metadataCodec.idempotency.encode(idempotency(value), {
        scope: "namespace",
        namespace,
      });
    },
    decodeIdempotency(bytes) {
      return idempotency(
        metadataCodec.idempotency.decode(bytes, { scope: "namespace", namespace }),
      );
    },
    encodeSequences(value) {
      return metadataCodec.sequences.encode(sequences(value), { scope: "namespace", namespace });
    },
    decodeSequences(bytes) {
      return sequences(metadataCodec.sequences.decode(bytes, { scope: "namespace", namespace }));
    },
    encodeIndexPolicy(value) {
      const policy = validateIndexPolicy(value);

      return metadataCodec.indexPolicies.encode(
        { maxKeys: policy.maxKeys, maxNodeBytes: policy.maxNodeBytes },
        { scope: "namespace", namespace },
      );
    },
    decodeIndexPolicy(bytes) {
      return validateIndexPolicy(
        metadataCodec.indexPolicies.decode(bytes, { scope: "namespace", namespace }),
      );
    },
    encodeStatistics(value: readonly PersistedStatistics[]) {
      if (value.length > 1024) throw new Error("APSE statistics entry limit exceeded");
      return metadataCodec.statistics.encode(
        { entries: value, physical: physical?.snapshot() ?? null },
        { scope: "namespace", namespace },
      );
    },
    decodeStatistics(bytes, catalog) {
      const payload = metadataCodec.statistics.decode(bytes, { scope: "namespace", namespace });
      physical?.restore(payload.physical);
      return restoreStatisticsEntries(payload.entries, catalog);
    },
  };

  return Object.freeze(metadata);
}
