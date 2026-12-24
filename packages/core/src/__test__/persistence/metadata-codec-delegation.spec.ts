import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { emptyManifest } from "../../commit/metadata-models.js";
import type {
  AtomicControlHead,
  CommitRecord,
  IdempotencyLedger,
  Manifest,
  OwnershipLease,
  OwnershipLock,
  PhysicalMigrationProgress,
} from "../../commit/metadata-models.js";
import type { IndexPagePolicy } from "../../physical/contracts/index-storage-strategy.js";
import type {
  PersistedStatistics,
  StatisticsMetadata,
} from "../../query/statistics/statistics.types.js";
import { compactStatistics } from "../../physical/codecs/shared/statistics.js";
import { JSONCodec } from "../../physical/codecs/json/json-codec.js";
import { SegmentedCodec } from "../../physical/codecs/segmented/segmented-codec.js";
import { BinaryCodec } from "../../physical/codecs/binary/binary-codec.js";
import { unframe } from "../../physical/codecs/binary/binary-format.js";
import { decodeValue } from "../../physical/codecs/binary/value-format.js";
import type {
  MetadataCodec,
  MetadataContext,
  MetadataFamily,
  OutcomeMetadata,
} from "../../physical/contracts/physical-codec.js";
import { createPhysicalStorage } from "../../physical/composition/physical-storage-factory.js";
import { createAdaptiveMetadata } from "../../physical/strategies/adaptive/metadata.js";
import type { PhysicalCodecConstructor } from "../../physical/contracts/physical-codec.js";

it.each([JSONCodec, SegmentedCodec, BinaryCodec] satisfies readonly PhysicalCodecConstructor[])(
  "%s round-trips transactional physical manifest bindings",
  (Codec) => {
    const physical = createPhysicalStorage({}, Codec).physical,
      transactionId = randomUUID();
    if (!physical.references.layoutKey)
      throw new Error("Classic reference strategy must support layout keys");
    const layoutReference = physical.references.layoutKey("a".repeat(64)),
      manifest = {
        ...emptyManifest(),
        physicalCodecIdentity: physical.codec.formatIdentity,
        physicalLayouts: new Map([["items", layoutReference]]),
        physicalLineages: new Map([["items", transactionId]]),
        physicalMaintenance: new Map([["record-layout:items", 123]]),
      },
      decoded = physical.metadata.decodeManifest(physical.metadata.encodeManifest(manifest));

    expect(decoded.physicalLayouts).toEqual(manifest.physicalLayouts);
    expect(decoded.physicalLineages).toEqual(manifest.physicalLineages);
    expect(decoded.physicalMaintenance).toEqual(manifest.physicalMaintenance);
    expect(decoded.physicalCodecIdentity).toBe(manifest.physicalCodecIdentity);
  },
);

it("decodes a persisted CPSE BinaryCodec outcome tuple", () => {
  const physical = createPhysicalStorage({}, BinaryCodec).physical,
    id = randomUUID(),
    bytes = physical.metadata.encodeOutcome(id, "committed");

  expect(physical.metadata.decodeOutcome(bytes, id)).toBe("committed");
  expect(() => physical.metadata.decodeOutcome(bytes, randomUUID())).toThrow(
    "Transaction outcome identity mismatch",
  );
});

it.each([JSONCodec, SegmentedCodec, BinaryCodec] satisfies readonly PhysicalCodecConstructor[])(
  "%s encodes and decodes outcome semantics under global and namespace contexts",
  (Codec) => {
    const codec = new Codec().metadata,
      outcome = { id: randomUUID(), status: "not_committed" as const },
      contexts = [
        { scope: "global" as const },
        { scope: "namespace" as const, namespace: "outcome-test" },
      ];
    for (const context of contexts) {
      const bytes = codec.outcomes.encode(outcome, context);
      expect(codec.outcomes.decode(bytes, outcome.id, context)).toEqual(outcome);
    }
  },
);

it.each([JSONCodec, SegmentedCodec, BinaryCodec] satisfies readonly PhysicalCodecConstructor[])(
  "%s encodes and decodes commit semantics under global and namespace contexts",
  (Codec) => {
    const codec = new Codec().metadata,
      commit = { format: 1 as const, transactionId: randomUUID(), previous: null },
      contexts = [
        { scope: "global" as const },
        { scope: "namespace" as const, namespace: "commit-test" },
      ];
    for (const context of contexts) {
      const bytes = codec.commits.encode(commit, context);
      expect(codec.commits.decode(bytes, context)).toEqual(commit);
    }
  },
);

it.each([JSONCodec, SegmentedCodec, BinaryCodec] satisfies readonly PhysicalCodecConstructor[])(
  "%s validates sequence semantics under global and namespace contexts",
  (Codec) => {
    const codec = new Codec().metadata,
      value = { "items/id": 42 },
      contexts = [
        { scope: "global" as const },
        { scope: "namespace" as const, namespace: "sequences-test" },
      ];
    for (const context of contexts) {
      const bytes = codec.sequences.encode(value, context);
      expect(codec.sequences.decode(bytes, context)).toEqual(value);
      expect(() => codec.sequences.encode({ invalid: -1 }, context)).toThrow(
        "Invalid sequences metadata",
      );
    }
  },
);

it.each([JSONCodec, SegmentedCodec, BinaryCodec] satisfies readonly PhysicalCodecConstructor[])(
  "%s validates idempotency semantics under global and namespace contexts",
  (Codec) => {
    const codec = new Codec().metadata,
      value: IdempotencyLedger = { request: { id: randomUUID(), expires: 42 } },
      contexts = [
        { scope: "global" as const },
        { scope: "namespace" as const, namespace: "idempotency-test" },
      ];
    for (const context of contexts) {
      const bytes = codec.idempotency.encode(value, context);
      expect(codec.idempotency.decode(bytes, context)).toEqual(value);
      expect(() =>
        codec.idempotency.encode({ request: { id: "bad", expires: -1 } }, context),
      ).toThrow("Invalid idempotency metadata");
    }
  },
);

it.each([JSONCodec, SegmentedCodec, BinaryCodec] satisfies readonly PhysicalCodecConstructor[])(
  "%s validates ownership lock semantics under global and namespace contexts",
  (Codec) => {
    const codec = new Codec().metadata,
      value: OwnershipLock = { ownerId: randomUUID(), fencingToken: "1" },
      contexts = [
        { scope: "global" as const },
        { scope: "namespace" as const, namespace: "lock-test" },
      ];
    for (const context of contexts) {
      const bytes = codec.locks.encode(value, context);
      expect(codec.locks.decode(bytes, context)).toEqual(value);
      expect(() => codec.locks.encode({ ...value, fencingToken: "0" }, context)).toThrow(
        "Invalid lock metadata",
      );
    }
  },
);

it.each([JSONCodec, SegmentedCodec, BinaryCodec] satisfies readonly PhysicalCodecConstructor[])(
  "%s round-trips and validates ownership lease semantics under global and namespace contexts",
  (Codec) => {
    const codec = new Codec().metadata,
      value: OwnershipLease = {
        ownerId: randomUUID(),
        fencingToken: "1",
        lockCount: 0,
        priority: "1",
        expiresAt: 100,
        state: "active",
      },
      contexts = [
        { scope: "global" as const },
        { scope: "namespace" as const, namespace: "lease-test" },
      ];
    for (const context of contexts) {
      const bytes = codec.leases.encode(value, context);
      expect(codec.leases.decode(bytes, context)).toEqual(value);
      expect(() => codec.leases.encode({ ...value, priority: "2" }, context)).toThrow(
        "Invalid transaction lease",
      );
    }
    expect(() =>
      codec.leases.decode(codec.leases.encode(value, { scope: "namespace", namespace: "other" }), {
        scope: "namespace",
        namespace: "lease-test",
      }),
    ).toThrow("Foreign namespaced lease metadata");
  },
);

it.each([JSONCodec, SegmentedCodec, BinaryCodec] satisfies readonly PhysicalCodecConstructor[])(
  "%s round-trips typed migration progress under global and namespace contexts",
  (Codec) => {
    const codec = new Codec().metadata,
      value: PhysicalMigrationProgress = {
        source: "source-db",
        sourceGeneration: "generation-1",
        schemas: "a".repeat(64),
        targetEngine: "classic",
        phase: "copy",
        position: 0,
        cursor: null,
        records: 0,
        destinationGeneration: "generation-2",
      },
      contexts = [
        { scope: "global" as const },
        { scope: "namespace" as const, namespace: "migration-test" },
      ];
    for (const context of contexts) {
      const bytes = codec.migrations.encode(value, context);
      expect(codec.migrations.decode(bytes, context)).toEqual(value);
      const expected = context.scope === "global" ? value : [context.namespace, value];
      if (Codec === BinaryCodec) {
        expect(Buffer.from(bytes.subarray(0, 4)).toString()).toBe("DBX1");
        expect(decodeValue(unframe("DBX1", bytes))).toEqual(expected);
      } else
        expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual(
          context.scope === "global"
            ? { identity: "duraxis.physical-migration", format: 1, value }
            : expected,
        );
      expect(() => codec.migrations.encode({ ...value, position: -1 }, context)).toThrow(
        "Invalid physical migration progress",
      );
    }
  },
);

it.each([JSONCodec, SegmentedCodec, BinaryCodec] satisfies readonly PhysicalCodecConstructor[])(
  "%s round-trips index policy semantics without changing persisted bytes",
  (Codec) => {
    const codec = new Codec().metadata,
      value: Pick<IndexPagePolicy, "maxKeys" | "maxNodeBytes"> = {
        maxKeys: 64,
        maxNodeBytes: 4096,
      },
      contexts = [
        { scope: "global" as const },
        { scope: "namespace" as const, namespace: "index-policy-test" },
      ];
    for (const context of contexts) {
      const bytes = codec.indexPolicies.encode(value, context);
      expect(codec.indexPolicies.decode(bytes, context)).toEqual(value);
      const expected =
        context.scope === "global"
          ? [value.maxKeys, value.maxNodeBytes]
          : [context.namespace, [value.maxKeys, value.maxNodeBytes]];
      if (Codec === BinaryCodec) {
        expect(Buffer.from(bytes.subarray(0, 4)).toString()).toBe("DBT1");
        expect(decodeValue(unframe("DBT1", bytes))).toEqual(expected);
      } else expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual(expected);
    }
  },
);

it.each([JSONCodec, SegmentedCodec, BinaryCodec] satisfies readonly PhysicalCodecConstructor[])(
  "%s round-trips typed statistics semantics and physical observations",
  (Codec) => {
    const codec = new Codec().metadata,
      entry: PersistedStatistics = {
        collection: "items",
        schemaSignature: "a".repeat(64),
        generation: "generation-1",
        recordCount: 0,
        totalRecordBytes: 0,
        averageRecordBytes: 0,
        sampleSize: 0,
        confidence: 0,
        fields: [],
        indexes: [],
        analyzedGeneration: "generation-1",
        analyzedAt: 1,
        mutationCount: 0,
        revision: 0,
        recordCountExact: true,
        lifecycle: {
          baseConfidence: 0,
          baseExact: true,
          mutations: 0,
          puts: 0,
          deletes: 0,
          unknown: false,
        },
      },
      physical = {
        indexes: { identity: "catalog-identity", entries: [] },
        records: [],
      },
      values: readonly [StatisticsMetadata, MetadataContext][] = [
        [{ entries: [entry], physical: null }, { scope: "global" }],
        [
          { entries: [entry], physical },
          { scope: "namespace", namespace: "statistics-test" },
        ],
      ];
    for (const [value, context] of values) {
      const bytes = codec.statistics.encode(value, context),
        decoded = codec.statistics.decode(bytes, context);
      expect(decoded).toEqual({ entries: compactStatistics([entry]), physical: value.physical });
    }
  },
);

it.each([JSONCodec, SegmentedCodec, BinaryCodec] satisfies readonly PhysicalCodecConstructor[])(
  "%s round-trips manifest metadata through its typed operation without changing bytes",
  (Codec) => {
    const codec = new Codec().metadata,
      manifest = {
        ...emptyManifest(),
        transactionId: randomUUID(),
        physicalCodecIdentity: "format-v1",
        physicalLayouts: new Map([["items", "layout-reference"]]),
        physicalLineages: new Map([["items", randomUUID()]]),
        physicalMaintenance: new Map([["record-layout:items", 42]]),
      },
      bytes = codec.manifests.encode(manifest, { scope: "global" });
    expect(codec.manifests.decode(bytes, { scope: "global" })).toEqual(manifest);
  },
);

it.each([JSONCodec, SegmentedCodec, BinaryCodec] satisfies readonly PhysicalCodecConstructor[])(
  "%s round-trips control heads in global and namespaced metadata contexts",
  (Codec) => {
    const physical = createPhysicalStorage({}, Codec).physical,
      codec = physical.codec.metadata,
      head: AtomicControlHead = physical.metadata.decodeControlHead(
        physical.metadata.encodeManifest(emptyManifest()),
      ),
      contexts = [
        { scope: "global" as const },
        { scope: "namespace" as const, namespace: "control-head-test" },
      ];
    for (const context of contexts) {
      const bytes = codec.controlHeads.encode(head, context);
      expect(codec.controlHeads.decode(bytes, context)).toEqual(head);
    }
  },
);

it("delegates every CPSE metadata family to the injected metadata codec", () => {
  const counts = new Map<string, number>(),
    json = new JSONCodec(),
    wrapped: MetadataCodec = Object.freeze({
      maxBytes: json.metadata.maxBytes,
      outcomes: Object.freeze({
        encode(value: OutcomeMetadata, context: MetadataContext) {
          counts.set("encode:outcome", (counts.get("encode:outcome") ?? 0) + 1);
          return json.metadata.outcomes.encode(value, context);
        },
        decode(bytes: Uint8Array, id: string, context: MetadataContext) {
          counts.set("decode:outcome", (counts.get("decode:outcome") ?? 0) + 1);
          return json.metadata.outcomes.decode(bytes, id, context);
        },
      }),
      commits: Object.freeze({
        encode(value: CommitRecord, context: MetadataContext) {
          counts.set("encode:commit", (counts.get("encode:commit") ?? 0) + 1);
          return json.metadata.commits.encode(value, context);
        },
        decode(bytes: Uint8Array, context: MetadataContext) {
          counts.set("decode:commit", (counts.get("decode:commit") ?? 0) + 1);
          return json.metadata.commits.decode(bytes, context);
        },
      }),
      sequences: Object.freeze({
        encode(value: Readonly<Record<string, number>>, context: MetadataContext) {
          counts.set("encode:sequences", (counts.get("encode:sequences") ?? 0) + 1);
          return json.metadata.sequences.encode(value, context);
        },
        decode(bytes: Uint8Array, context: MetadataContext) {
          counts.set("decode:sequences", (counts.get("decode:sequences") ?? 0) + 1);
          return json.metadata.sequences.decode(bytes, context);
        },
      }),
      idempotency: Object.freeze({
        encode(value: IdempotencyLedger, context: MetadataContext) {
          counts.set("encode:idempotency", (counts.get("encode:idempotency") ?? 0) + 1);
          return json.metadata.idempotency.encode(value, context);
        },
        decode(bytes: Uint8Array, context: MetadataContext) {
          counts.set("decode:idempotency", (counts.get("decode:idempotency") ?? 0) + 1);
          return json.metadata.idempotency.decode(bytes, context);
        },
      }),
      locks: Object.freeze({
        encode(value: OwnershipLock, context: MetadataContext) {
          counts.set("encode:lock", (counts.get("encode:lock") ?? 0) + 1);
          return json.metadata.locks.encode(value, context);
        },
        decode(bytes: Uint8Array, context: MetadataContext) {
          counts.set("decode:lock", (counts.get("decode:lock") ?? 0) + 1);
          return json.metadata.locks.decode(bytes, context);
        },
      }),
      leases: Object.freeze({
        encode(value: OwnershipLease, context: MetadataContext) {
          counts.set("encode:lease", (counts.get("encode:lease") ?? 0) + 1);
          return json.metadata.leases.encode(value, context);
        },
        decode(bytes: Uint8Array, context: MetadataContext) {
          counts.set("decode:lease", (counts.get("decode:lease") ?? 0) + 1);
          return json.metadata.leases.decode(bytes, context);
        },
      }),
      migrations: Object.freeze({
        encode(value: PhysicalMigrationProgress, context: MetadataContext) {
          counts.set("encode:migration", (counts.get("encode:migration") ?? 0) + 1);
          return json.metadata.migrations.encode(value, context);
        },
        decode(bytes: Uint8Array, context: MetadataContext) {
          counts.set("decode:migration", (counts.get("decode:migration") ?? 0) + 1);
          return json.metadata.migrations.decode(bytes, context);
        },
      }),
      indexPolicies: Object.freeze({
        encode(value: Pick<IndexPagePolicy, "maxKeys" | "maxNodeBytes">, context: MetadataContext) {
          counts.set("encode:index-policy", (counts.get("encode:index-policy") ?? 0) + 1);
          return json.metadata.indexPolicies.encode(value, context);
        },
        decode(bytes: Uint8Array, context: MetadataContext) {
          counts.set("decode:index-policy", (counts.get("decode:index-policy") ?? 0) + 1);
          return json.metadata.indexPolicies.decode(bytes, context);
        },
      }),
      statistics: Object.freeze({
        encode(value: StatisticsMetadata, context: MetadataContext) {
          counts.set("encode:statistics", (counts.get("encode:statistics") ?? 0) + 1);
          return json.metadata.statistics.encode(value, context);
        },
        decode(bytes: Uint8Array, context: MetadataContext) {
          counts.set("decode:statistics", (counts.get("decode:statistics") ?? 0) + 1);
          return json.metadata.statistics.decode(bytes, context);
        },
      }),
      manifests: Object.freeze({
        encode(value: Manifest, context: MetadataContext) {
          counts.set("encode:manifest", (counts.get("encode:manifest") ?? 0) + 1);
          return json.metadata.manifests.encode(value, context);
        },
        decode(bytes: Uint8Array, context: MetadataContext) {
          counts.set("decode:manifest", (counts.get("decode:manifest") ?? 0) + 1);
          return json.metadata.manifests.decode(bytes, context);
        },
      }),
      controlHeads: Object.freeze({
        encode(value: AtomicControlHead, context: MetadataContext) {
          counts.set("encode:control-head", (counts.get("encode:control-head") ?? 0) + 1);
          return json.metadata.controlHeads.encode(value, context);
        },
        decode(bytes: Uint8Array, context: MetadataContext) {
          counts.set("decode:control-head", (counts.get("decode:control-head") ?? 0) + 1);
          return json.metadata.controlHeads.decode(bytes, context);
        },
      }),
    }),
    physical = createPhysicalStorage(
      {},
      class extends JSONCodec {
        public override readonly metadata = wrapped;
      },
    ).physical,
    metadata = physical.metadata,
    refs = physical.references,
    manifest = emptyManifest(),
    manifestBytes = metadata.encodeManifest(manifest),
    head = metadata.decodeControlHead(manifestBytes),
    commitId = randomUUID(),
    commitBytes = metadata.encodeCommitRecord({
      format: 1,
      transactionId: commitId,
      previous: null,
    }),
    commitKey = refs.commitKey(commitId, commitBytes),
    ownerId = randomUUID(),
    lock = { ownerId, fencingToken: "1" },
    lease = {
      ...lock,
      priority: "1",
      expiresAt: 100,
      state: "active" as const,
      lockCount: 0,
    };

  metadata.decodeManifest(manifestBytes);
  metadata.manifestFromControlHead(head);
  metadata.encodeControlHead(head);
  metadata.decodeControlHead(metadata.encodeControlHead(head));
  metadata.encodeCommitRecord({ format: 1, transactionId: randomUUID(), previous: commitKey });
  metadata.decodeCommitRecord(commitBytes, commitKey);
  metadata.encodeStatistics([]);
  metadata.decodeStatistics(metadata.encodeStatistics([]), new Map());
  metadata.encodeOwnership(lock, false);
  metadata.decodeOwnership(metadata.encodeOwnership(lock, false), false);
  metadata.encodeOwnership(lease, true);
  metadata.decodeOwnership(metadata.encodeOwnership(lease, true), true);
  metadata.encodeOutcome(ownerId, "committed");
  metadata.decodeOutcome(metadata.encodeOutcome(ownerId, "committed"), ownerId);
  metadata.encodeIdempotency({});
  metadata.decodeIdempotency(metadata.encodeIdempotency({}));
  metadata.encodeSequences({ next: 1 });
  metadata.decodeSequences(metadata.encodeSequences({ next: 1 }));
  const migration: PhysicalMigrationProgress = {
    source: "source-db",
    sourceGeneration: "generation-1",
    schemas: "a".repeat(64),
    targetEngine: "classic",
    phase: "copy",
    position: 0,
    cursor: null,
    records: 0,
    destinationGeneration: "generation-2",
  };
  metadata.encodeMigration(migration);
  metadata.decodeMigration(metadata.encodeMigration(migration));

  for (const family of [
    "manifest",
    "control-head",
    "commit",
    "statistics",
    "lock",
    "lease",
    "outcome",
    "idempotency",
    "sequences",
    "migration",
  ] satisfies readonly MetadataFamily[]) {
    expect(counts.get(`encode:${family}`)).toBeGreaterThan(0);
    expect(counts.get(`decode:${family}`)).toBeGreaterThan(0);
  }
});

it("delegates APSE index policy metadata through its injected metadata codec", () => {
  const calls: MetadataFamily[] = [],
    binary = new BinaryCodec(),
    metadataCodec: MetadataCodec = Object.freeze({
      maxBytes: binary.metadata.maxBytes,
      outcomes: binary.metadata.outcomes,
      commits: binary.metadata.commits,
      sequences: binary.metadata.sequences,
      idempotency: binary.metadata.idempotency,
      locks: binary.metadata.locks,
      leases: binary.metadata.leases,
      migrations: binary.metadata.migrations,
      indexPolicies: Object.freeze({
        encode(value: Pick<IndexPagePolicy, "maxKeys" | "maxNodeBytes">, context: MetadataContext) {
          calls.push("index-policy");
          return binary.metadata.indexPolicies.encode(value, context);
        },
        decode(bytes: Uint8Array, context: MetadataContext) {
          calls.push("index-policy");
          return binary.metadata.indexPolicies.decode(bytes, context);
        },
      }),
      statistics: binary.metadata.statistics,
      manifests: binary.metadata.manifests,
      controlHeads: binary.metadata.controlHeads,
    });
  const engine = createPhysicalStorage(
    {
      storage: new MemoryStorageDriver(),
      physicalStorage: { strategy: "adaptive" },
    },
    class extends BinaryCodec {
      public override readonly metadata = metadataCodec;
    },
  ).physical;
  const adaptive = createAdaptiveMetadata(
    "metadata-delegation",
    engine.references,
    undefined,
    {},
    metadataCodec,
  );
  const policy = { maxKeys: 64, maxNodeBytes: 4096 };
  expect(adaptive.decodeIndexPolicy(adaptive.encodeIndexPolicy(policy))).toEqual(policy);
  expect(calls).toContain("index-policy");
});
