import { expect, it, vi } from "vitest";
import { createAdaptiveReferences } from "../../../physical/strategies/adaptive/references.js";
import { createAdaptiveMetadata } from "../../../physical/strategies/adaptive/metadata.js";
import { emptyManifest } from "../../../commit/metadata-models.js";
import { frame, unframe, digest } from "../../../physical/codecs/binary/binary-format.js";
import { decodeValue, encodeValue } from "../../../physical/codecs/binary/value-format.js";
import { createClassicEngine } from "../../../physical/strategies/classic/classic-engine.js";
import { JSONCodec } from "../../../physical/codecs/json/json-codec.js";
import { BinaryCodec } from "../../../physical/codecs/binary/binary-codec.js";
import {
  collectionSchemaSignature,
  normalizeCollection,
} from "../../../catalog/collection-schema-model.js";
import type { PersistedStatistics } from "../../../query/statistics/statistics.types.js";
import { compileLayout, layoutIdentity } from "../../../physical/codecs/binary/layout-format.js";
import { encodePagePolicy } from "../../../physical/codecs/binary/policy-format.js";

const id = "00000000-0000-4000-8000-000000000001";
const refs = createAdaptiveReferences(
    "test",
    new BinaryCodec().references,
    new BinaryCodec().layouts,
  ),
  metadataCodec = new BinaryCodec().metadata,
  metadata = createAdaptiveMetadata("test", refs, undefined, undefined, metadataCodec);

it("pins deterministic wire digests for all Core binary metadata families and root policy bytes", () => {
  const lock = { ownerId: id, fencingToken: "1" };
  const head = {
    ...metadata.decodeControlHead(metadata.encodeManifest(emptyManifest())),
    controlRevision: id,
  };
  const families = {
    DBH: metadata.encodeControlHead(head),
    DBC: metadata.encodeCommitRecord({ format: 1, transactionId: id, previous: null }),
    DBL: metadata.encodeOwnership(lock, false),
    DBE: metadata.encodeOwnership(
      { ...lock, priority: "1", expiresAt: 123, lockCount: 0, state: "active" },
      true,
    ),
    DBO: metadata.encodeOutcome(id, "committed"),
    DBI: metadata.encodeIdempotency({ once: { id, expires: 123 } }),
    DBQ: metadata.encodeSequences({ "items/id": 42 }),
    DBT: metadata.encodeIndexPolicy({ maxKeys: 64, maxNodeBytes: 4096 }),
    DBS: metadata.encodeStatistics([]),
    DBX: metadata.encodeMigration({
      source: "source-db",
      sourceGeneration: "generation-1",
      schemas: "a".repeat(64),
      targetEngine: "classic",
      phase: "copy",
      position: 0,
      cursor: null,
      records: 0,
      destinationGeneration: "generation-2",
    }),
    rootPolicy: encodePagePolicy({
      maxKeys: 64,
      maxNodeBytes: 4096,
      leafBytes: 2048,
      internalBytes: 4096,
      targetOccupancy: 0.75,
    }),
  };
  expect(
    Object.fromEntries(
      Object.entries(families).map(([family, bytes]) => [
        family,
        { bytes: bytes.length, sha256: Buffer.from(digest(bytes)).toString("hex") },
      ]),
    ),
  ).toMatchInlineSnapshot(`
    {
      "DBC": {
        "bytes": 99,
        "sha256": "886e162e1b69fadc51d19cd1cbebc1fefd0cf0dde0ea16eddbeed821735c4eb2",
      },
      "DBE": {
        "bytes": 195,
        "sha256": "b03007e76f9a6338af6d10a99d66b1f2bf8d588ef1ac6915a1a6299534b41720",
      },
      "DBH": {
        "bytes": 396,
        "sha256": "7364f02c6b4d1bb1e4e190e0d14472e27046c21f94f3bed0537cdd4d7df2b84f",
      },
      "DBI": {
        "bytes": 128,
        "sha256": "23b2a8a3b673c45b6213f3b474d5def8d795ce5bb1bf00734494929168d00ea7",
      },
      "DBL": {
        "bytes": 125,
        "sha256": "f22643c245c1918a8d0dd7421096d9ee480ffc10d80ed55a4c11b330970eef87",
      },
      "DBO": {
        "bytes": 107,
        "sha256": "24f3a5b0977b909c1ea1d4b9ae18c40583858e74a64244e5f13aa14ce355456d",
      },
      "DBQ": {
        "bytes": 78,
        "sha256": "0dfe3e800bfc7420a2e67ef82a188becd3c2f0a4c4ccaa6fac474b0a50de64c6",
      },
      "DBS": {
        "bytes": 81,
        "sha256": "16efd87f0913449ccf2201ec27174f3562d85aa64b12503a75b13f6b55722068",
      },
      "DBT": {
        "bytes": 77,
        "sha256": "a84d5b6bd626b6a4c4b00cfcc3e220ee90ecedf47373fea68dfbe9b9d454b7b4",
      },
      "DBX": {
        "bytes": 310,
        "sha256": "1a4076192bcebe1992c88fd36c07b69af1ff5946b21faacac69dd6637583ddb1",
      },
      "rootPolicy": {
        "bytes": 20,
        "sha256": "67788823380187fc7b9fb3875919f89d3342315d4e8397cf12081ea5c6ec5084",
      },
    }
  `);
});

it("round trips all control, transaction and administrative metadata without JSON staging", () => {
  const json = vi.spyOn(JSON, "stringify").mockImplementation(() => {
    throw Error("JSON staging");
  });
  try {
    const bytes = metadata.encodeManifest(emptyManifest()),
      head = metadata.decodeControlHead(bytes);
    expect(metadata.decodeManifest(bytes)).toEqual(emptyManifest());
    expect(metadata.encodeControlHead(head)).toEqual(bytes);
    const data = metadata.encodeCommitRecord({ format: 1, transactionId: id, previous: null }),
      key = refs.commitKey(id, data);
    expect(metadata.decodeCommitRecord(data, key)).toEqual({
      format: 1,
      transactionId: id,
      previous: null,
    });
    expect(() =>
      metadata.decodeCommitRecord(
        data,
        refs.commitKey("00000000-0000-4000-8000-000000000002", data),
      ),
    ).toThrow("identity");
    const lock = { ownerId: id, fencingToken: "123" };
    const lease = {
      ...lock,
      priority: "123",
      lockCount: 7,
      state: "active" as const,
      expiresAt: 12345,
    };
    expect(metadata.decodeOwnership(metadata.encodeOwnership(lock, false), false)).toEqual(lock);
    expect(metadata.decodeOwnership(metadata.encodeOwnership(lease, true), true)).toEqual(lease);
    const revoked = { ...lease, state: "revoked" as const, outcome: "aborted" as const };
    expect(metadata.decodeOwnership(metadata.encodeOwnership(revoked, true), true)).toEqual(
      revoked,
    );
    expect(() => metadata.encodeOwnership({ ...lease, priority: "122" }, true)).toThrow();
    for (const status of ["committed", "not_committed"] as const)
      expect(metadata.decodeOutcome(metadata.encodeOutcome(id, status), id)).toBe(status);
    expect(() =>
      metadata.decodeOutcome(metadata.encodeOutcome(id, "committed"), "foreign"),
    ).toThrow();
    const sequences = { "items/id": 123 };
    expect(metadata.decodeSequences(metadata.encodeSequences(sequences))).toEqual(sequences);
    const ledger = { request: { id, expires: 100 } };
    expect(metadata.decodeIdempotency(metadata.encodeIdempotency(ledger))).toEqual(ledger);
    expect(() => metadata.encodeSequences({ invalid: -1 })).toThrow();
    const policy = { maxKeys: 4096, maxNodeBytes: 8192 };
    expect(metadata.decodeIndexPolicy(metadata.encodeIndexPolicy(policy))).toEqual(policy);
    expect(metadata.decodeStatistics(metadata.encodeStatistics([]), new Map())).toEqual([]);
  } finally {
    json.mockRestore();
  }
});

it("binds schemas, generations, roots, identities, families and namespaces", () => {
  const schema = normalizeCollection({
    name: "items",
    fields: { id: { type: "string", primary: true } },
    indexes: [],
  });
  const manifest = {
    ...emptyManifest(),
    catalog: new Map([[schema.name, schema]]),
    physicalLayouts: new Map([
      [schema.name, refs.layoutKey(layoutIdentity(compileLayout(schema)))],
    ]),
    physicalLineages: new Map([[schema.name, id]]),
  };
  expect(() => metadata.encodeManifest({ ...manifest, physicalLayouts: new Map() })).toThrow(
    "binding",
  );
  const bytes = metadata.encodeManifest(manifest);
  expect(metadata.decodeManifest(bytes)).toEqual(manifest);
  expect(() =>
    createAdaptiveMetadata(
      "foreign",
      createAdaptiveReferences("foreign", new BinaryCodec().references, new BinaryCodec().layouts),
      undefined,
      undefined,
      metadataCodec,
    ).decodeManifest(bytes),
  ).toThrow("namespace");
  expect(() =>
    createClassicEngine({ namespace: "test" }, new JSONCodec()).physical.metadata.decodeManifest(
      bytes,
    ),
  ).toThrow();
  const raw = decodeValue(unframe("DBH1", bytes)) as [string, Record<string, unknown>];
  const model = raw[1].manifest as Record<string, unknown>,
    reference = manifest.physicalLayouts.get(schema.name)!;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_",
    noncanonical = reference.slice(0, -1) + alphabet[alphabet.indexOf(reference.at(-1)!) | 1];
  for (const changes of [
    { layouts: { [schema.name]: noncanonical } },
    { maintenance: { foreign: 1 } },
  ])
    expect(() =>
      metadata.decodeManifest(
        frame("DBH1", encodeValue([raw[0], { ...raw[1], manifest: { ...model, ...changes } }])),
      ),
    ).toThrow();
  for (const changes of [
    { engineVersion: 2 },
    { engine: "classic" },
    { dataGeneration: "foreign" },
    { lockRoot: "foreign" },
    { fencingSequence: "-1" },
  ]) {
    expect(() =>
      metadata.decodeControlHead(frame("DBH1", encodeValue([raw[0], { ...raw[1], ...changes }]))),
    ).toThrow();
  }
  for (let i = 0; i < bytes.length; i++) {
    const bad = bytes.slice();
    bad[i] = bad[i]! ^ 1;
    expect(() => metadata.decodeManifest(bad)).toThrow();
  }
  expect(() => metadata.decodeSequences(metadata.encodeIdempotency({}))).toThrow();
});

it("restores bounded statistics with the shared lifecycle and schema validators", () => {
  const schema = normalizeCollection({
    name: "items",
    fields: { id: { type: "string", primary: true } },
    indexes: [],
  });
  const catalog = new Map([[schema.name, schema]]);
  const value: PersistedStatistics = {
    collection: schema.name,
    schemaSignature: collectionSchemaSignature(schema)!,
    generation: id,
    recordCount: 2,
    totalRecordBytes: 40,
    averageRecordBytes: 20,
    sampleSize: 2,
    confidence: 1,
    fields: [],
    indexes: [],
    analyzedGeneration: id,
    analyzedAt: 100,
    mutationCount: 0,
    revision: 1,
    recordCountExact: true,
    lifecycle: {
      baseConfidence: 1,
      baseExact: true,
      mutations: 0,
      puts: 0,
      deletes: 0,
      unknown: false,
    },
  };
  const bytes = metadata.encodeStatistics([value]);
  expect(metadata.decodeStatistics(bytes, catalog)).toEqual([value]);
  expect(metadata.decodeStatistics(bytes, new Map())).toEqual([]);
  const bad = metadata.encodeStatistics([{ ...value, confidence: 2 }]);
  expect(metadata.decodeStatistics(bad, catalog)).toEqual([]);
});
