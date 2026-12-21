import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase } from "../../../database/duraxis-database.js";
import { JSONCodec } from "../../../physical/codecs/json/json-codec.js";
import { SegmentedCodec } from "../../../physical/codecs/segmented/segmented-codec.js";
import { BinaryCodec } from "../../../physical/codecs/binary/binary-codec.js";
import { createPhysicalStorage } from "../../../physical/composition/physical-storage-factory.js";
import { createClassicEngine } from "../../../physical/strategies/classic/classic-engine.js";
import type { CollectionDefinition } from "../../../catalog/collection-schema-model.js";
import type {
  PhysicalCodec,
  ObjectReferenceDescriptor,
  RecordEncodingRepresentation,
  IndexPageCodec,
} from "../../../physical/contracts/physical-codec.js";
import type { BPlusTreeNode } from "../../../indexes/bptree/bptree-node.js";
import type { MetadataContext } from "../../../physical/contracts/physical-codec.js";
import type { Manifest } from "../../../commit/metadata-models.js";
import { compileLayout } from "../../../physical/codecs/binary/layout-format.js";
import { encodePagePolicy } from "../../../physical/codecs/binary/policy-format.js";
import { STORAGE_COST_PROFILES } from "../../../query/planner/optimizer-options.js";
import { DEFAULT_RESOURCE_LIMITS } from "../../../resources/resource-manager.js";
import { ResourceScope } from "../../../resources/resource-manager.js";
import { sha256 } from "../../../integrity/integrity.js";
import { definePhysicalCodecDriverSuite } from "../../physical-codec-driver-conformance.js";
import type { Snapshot } from "../../../commit/metadata-models.js";

definePhysicalCodecDriverSuite("Memory", () => new MemoryStorageDriver());

it("instantiates an injected codec class once per physical storage and invokes its record codec", () => {
  let instances = 0,
    encodes = 0;
  class InstrumentedCodec extends JSONCodec {
    public override readonly records: PhysicalCodec["records"];
    public constructor() {
      super();
      instances++;
      const records = new JSONCodec().records;
      this.records = Object.freeze({
        ...records,
        encode: (...args: Parameters<typeof records.encode>) => {
          encodes++;
          return records.encode(...args);
        },
      }) as PhysicalCodec["records"];
    }
  }
  const physical = createPhysicalStorage({}, InstrumentedCodec).physical;
  const schema = { name: "items", fields: {}, indexes: [] };
  physical.records.prepareDocument({ value: "called" }, schema, undefined, {
    maxDocumentBytes: 1024,
    maxTransactionWorkingBytes: 4096,
    maxDocumentDepth: 16,
  } as never);
  expect(instances).toBe(1);
  expect(encodes).toBe(1);
  expect(physical.codec).toBeDefined();
  expect(physical.indexes.pages).toBe(physical.codec.pages);
});

it("rejects a codec without record validation before physical storage setup", () => {
  class MissingValidationCodec extends JSONCodec {
    public override readonly records = new Proxy(
      { ...new JSONCodec().records },
      {
        get(target, property, receiver) {
          if (property === "validate") return undefined;
          return Reflect.get(target, property, receiver);
        },
      },
    );
  }
  expect(() =>
    createPhysicalStorage({ storage: new MemoryStorageDriver() }, MissingValidationCodec),
  ).toThrow("does not implement the required codec contracts");
});

it("accepts class-backed codec components and encoded page representations", () => {
  const base = new JSONCodec();
  class EncodedTextRepresentation {
    public readonly kind = "encoded" as const;
    public encode(bytes: Uint8Array): Uint8Array {
      return Uint8Array.from(bytes);
    }
    public decode(text: string): Uint8Array {
      return new TextEncoder().encode(text);
    }
  }
  class ClassBackedPages implements IndexPageCodec {
    public readonly maxBytes = base.pages.maxBytes;
    public readonly keyRepresentation = new EncodedTextRepresentation();
    public readonly valueRepresentation = new EncodedTextRepresentation();
    public encode(node: BPlusTreeNode): Uint8Array {
      return base.pages.encode(node);
    }
    public decode(bytes: Uint8Array): BPlusTreeNode {
      return base.pages.decode(bytes);
    }
    public measure(node: BPlusTreeNode): number {
      return base.pages.measure(node);
    }
    public cloneForStaging(node: BPlusTreeNode): BPlusTreeNode {
      return base.pages.cloneForStaging(node);
    }
  }
  class ClassBackedCodec implements PhysicalCodec {
    public readonly id = "class-backed-codec-v1";
    public readonly formatIdentity = base.formatIdentity;
    public readonly records = base.records;
    public readonly pages = new ClassBackedPages();
    public readonly references = base.references;
    public readonly metadata = {
      ...base.metadata,
      extension: new EncodedTextRepresentation(),
    };
  }
  const storage = new MemoryStorageDriver(),
    physical = createPhysicalStorage({ storage }, ClassBackedCodec).physical;
  expect(physical.codec.pages.keyRepresentation.kind).toBe("encoded");
  expect(physical.codec.pages.valueRepresentation.kind).toBe("encoded");
});

it("rejects malformed record validation results and releases verification reservations", async () => {
  class MalformedValidationCodec extends JSONCodec {
    public override readonly records = new Proxy(
      { ...new JSONCodec().records },
      {
        get(target, property, receiver) {
          if (property === "validate") return () => ({ kind: "decoded-document", document: null });
          return Reflect.get(target, property, receiver);
        },
      },
    );
  }
  const storage = new MemoryStorageDriver(),
    resources = new ResourceScope({
      workingBytes: DEFAULT_RESOURCE_LIMITS.maxTransactionWorkingBytes,
    }),
    physical = createPhysicalStorage({ storage }, resources, MalformedValidationCodec).physical,
    bytes = new JSONCodec().records.encode({ id: 1 });
  await expect(
    physical.records.validateRecord(bytes, {
      storage,
      resources,
      limits: {
        logicalDocumentBytes: 1024,
        persistedBytes: 4096,
        structuralBytes: 8192,
        structuralDepth: 16,
      },
    }),
  ).rejects.toThrow(/invalid RecordValidationResult/);
  expect(resources.metrics().current.workingBytes).toBe(0);
  resources.close();
});

it("rejects invalid capability and resource contracts before storage mutation", () => {
  class InvalidCapabilityCodec extends JSONCodec {
    public override readonly records = new Proxy(
      { ...new JSONCodec().records },
      {
        get(target, property, receiver) {
          if (property === "capabilities")
            return () => ({
              ...new JSONCodec().records.capabilities(),
              fieldRead: { kind: "storage-ranges", authentication: "sometimes" },
            });
          return Reflect.get(target, property, receiver);
        },
      },
    );
  }
  class InvalidBoundsCodec extends JSONCodec {
    public override readonly records = Object.freeze({
      ...new JSONCodec().records,
      resourceBounds() {
        return {
          retainedBytes: Number.MAX_SAFE_INTEGER + 1,
          preparationWorkingBytes: 0,
          finalizationWorkingBytes: 0,
          verificationWorkingBytes: 0,
          decodingWorkingBytes: 0,
        };
      },
    });
  }
  const storage = new MemoryStorageDriver();
  expect(() => createPhysicalStorage({ storage }, InvalidCapabilityCodec)).toThrow(
    /fieldRead.authentication has an unsupported discriminant/,
  );
  expect(() => createPhysicalStorage({ storage }, InvalidBoundsCodec)).toThrow(
    /invalid record resource bounds/,
  );
  expect(storage.getMetrics?.().writes).toBe(0);
});

it("rejects invocation-time bounds and conflicting layout descriptors before retaining bytes", async () => {
  let encodeCalls = 0;
  class InvocationBoundsCodec extends JSONCodec {
    public override readonly records: PhysicalCodec["records"] = Object.freeze({
      ...new JSONCodec().records,
      resourceBounds(logicalBytes: number) {
        return {
          retainedBytes: logicalBytes === 0 ? 0 : -1,
          preparationWorkingBytes: 0,
          finalizationWorkingBytes: 0,
          verificationWorkingBytes: 0,
          decodingWorkingBytes: 0,
        };
      },
      encodeDetailed(...args: Parameters<PhysicalCodec["records"]["encodeDetailed"]>) {
        encodeCalls++;
        return new JSONCodec().records.encodeDetailed(...args);
      },
    });
  }
  class ConflictingLayoutCodec extends BinaryCodec {
    public override readonly records: PhysicalCodec["records"] = Object.freeze({
      ...new BinaryCodec().records,
      encodeDetailed(...args: Parameters<PhysicalCodec["records"]["encodeDetailed"]>) {
        const descriptor = new BinaryCodec().records.encodeDetailed(...args);
        if (descriptor.representation.kind !== "layout-bound") return descriptor;
        return {
          ...descriptor,
          representation: { ...descriptor.representation, layoutIdentity: "foreign-layout" },
        };
      },
    });
  }
  const schema: CollectionDefinition = {
      name: "contract_validation",
      fields: { id: { type: "number", primary: true } },
      indexes: [],
    },
    invalidBounds = createPhysicalStorage({}, InvocationBoundsCodec).physical;
  await expect(
    invalidBounds.records.prepareDocument({ id: 1 }, schema, undefined, DEFAULT_RESOURCE_LIMITS),
  ).rejects.toThrow(/invalid record resource bounds/);
  expect(encodeCalls).toBe(0);

  const invalidLayout = createPhysicalStorage(
    { storage: new MemoryStorageDriver() },
    new ResourceScope({ workingBytes: DEFAULT_RESOURCE_LIMITS.maxTransactionWorkingBytes }),
    ConflictingLayoutCodec,
  ).physical;
  await expect(
    invalidLayout.records.prepareDocument({ id: 1 }, schema, undefined, DEFAULT_RESOURCE_LIMITS),
  ).rejects.toThrow(/layout identity conflicts/);
});

it("delegates custom page, reference and metadata operations through committed reopen reads", async () => {
  const schema: CollectionDefinition = {
    name: "instrumented_components",
    fields: {
      id: { type: "number" as const, primary: true },
      group: { type: "string" as const },
    },
    indexes: [{ name: "group_idx", fields: [{ field: "group", order: "ASC" }], unique: false }],
  };
  for (const strategy of ["classic", "adaptive"] as const) {
    const calls = {
      pageEncode: 0,
      pageDecode: 0,
      pageMeasure: 0,
      referenceEncode: 0,
      referenceDecode: 0,
      manifestEncode: 0,
      manifestDecode: 0,
      controlHeadDecode: 0,
    };
    class InstrumentedComponentsCodec implements PhysicalCodec {
      public readonly id = "instrumented-components-v1";
      public readonly formatIdentity = "instrumented-components-v1";
      public readonly records: PhysicalCodec["records"];
      public readonly pages: PhysicalCodec["pages"];
      public readonly references: PhysicalCodec["references"];
      public readonly metadata: PhysicalCodec["metadata"];
      public readonly layouts: NonNullable<PhysicalCodec["layouts"]>;
      public constructor() {
        const base = new BinaryCodec();
        this.records = base.records;
        this.layouts = base.layouts;
        this.pages = Object.freeze({
          ...base.pages,
          encode(node: BPlusTreeNode) {
            calls.pageEncode++;
            return base.pages.encode(node);
          },
          decode(bytes: Uint8Array) {
            calls.pageDecode++;
            return base.pages.decode(bytes);
          },
          measure(node: BPlusTreeNode) {
            calls.pageMeasure++;
            return base.pages.measure(node);
          },
        });
        this.references = Object.freeze({
          ...base.references,
          encode(value: string, context?: Parameters<typeof base.references.encode>[1]) {
            calls.referenceEncode++;
            return base.references.encode(value, context);
          },
          decode(bytes: Uint8Array, context?: Parameters<typeof base.references.decode>[1]) {
            calls.referenceDecode++;
            return base.references.decode(bytes, context);
          },
          encodeObjectDescriptor(descriptor: ObjectReferenceDescriptor) {
            calls.referenceEncode++;
            return base.references.encodeObjectDescriptor(descriptor);
          },
          decodeObjectDescriptor(bytes: Uint8Array) {
            calls.referenceDecode++;
            return base.references.decodeObjectDescriptor(bytes);
          },
        });
        this.metadata = Object.freeze({
          ...base.metadata,
          controlHeads: Object.freeze({
            encode(
              value: Parameters<typeof base.metadata.controlHeads.encode>[0],
              context: Parameters<typeof base.metadata.controlHeads.encode>[1],
            ) {
              return base.metadata.controlHeads.encode(value, context);
            },
            decode(
              bytes: Parameters<typeof base.metadata.controlHeads.decode>[0],
              context: Parameters<typeof base.metadata.controlHeads.decode>[1],
            ) {
              calls.controlHeadDecode++;
              return base.metadata.controlHeads.decode(bytes, context);
            },
          }),
          manifests: Object.freeze({
            encode(value: Manifest, context: MetadataContext) {
              calls.manifestEncode++;
              return base.metadata.manifests.encode(value, context);
            },
            decode(bytes: Uint8Array, context: MetadataContext) {
              calls.manifestDecode++;
              return base.metadata.manifests.decode(bytes, context);
            },
          }),
        });
      }
    }
    const storage = new MemoryStorageDriver(),
      options = {
        storage,
        physicalCodec: InstrumentedComponentsCodec,
        ...(strategy === "adaptive" ? { physicalStorage: { strategy } } : {}),
      },
      first = new DuraxisDatabase(options);
    await first.defineCollection(schema);
    await first.transaction(async (transaction) => {
      await transaction.insertDocument("instrumented_components", { id: 1, group: "a" });
      await transaction.insertDocument("instrumented_components", { id: 2, group: "a" });
    });
    await first.close();
    const readsBeforeReopen = {
      pageDecode: calls.pageDecode,
      referenceDecode: calls.referenceDecode,
      metadataDecode: calls.manifestDecode + calls.controlHeadDecode,
    };
    const reopened = new DuraxisDatabase(options);
    try {
      expect(await reopened.getDocument("instrumented_components", 1)).toEqual({ group: "a" });
      expect(calls.pageEncode).toBeGreaterThan(0);
      expect(calls.pageDecode).toBeGreaterThan(0);
      expect(calls.pageMeasure).toBeGreaterThan(0);
      expect(calls.referenceDecode).toBeGreaterThan(readsBeforeReopen.referenceDecode);
      expect(calls.manifestDecode + calls.controlHeadDecode).toBeGreaterThan(
        readsBeforeReopen.metadataDecode,
      );
      expect(calls.pageDecode).toBeGreaterThan(readsBeforeReopen.pageDecode);
    } finally {
      await reopened.close();
    }
  }
});

it("rejects custom authenticated range plans that conflict with their reference", () => {
  class ConflictingRangeCodec extends SegmentedCodec {
    public override readonly id = "conflicting-range-plan-v1";
    public override readonly records: PhysicalCodec["records"] = Object.freeze({
      ...new SegmentedCodec().records,
      planStorageRead(...args: Parameters<PhysicalCodec["records"]["planStorageRead"]>) {
        const operation = new SegmentedCodec().records.planStorageRead(...args);
        if (operation.kind !== "authenticated-ranges") return operation;
        return {
          kind: "authenticated-ranges" as const,
          plan: { ...operation.plan, expectedDigest: "00".repeat(32) },
        };
      },
    });
  }
  const storage = new MemoryStorageDriver(),
    physical = createPhysicalStorage({ storage }, ConflictingRangeCodec).physical,
    descriptor = new SegmentedCodec().records.encodeDetailed({ id: "r1", value: "range" }),
    reference = {
      serializedSize: descriptor.serializedSize,
      integrity: descriptor.integrity,
      representation: descriptor.representation,
    },
    key = physical.references.objectKey(descriptor.persistedBytes, reference);
  expect(() =>
    physical.records.planRead(key, 1024, 4096, {
      storage,
      schema: { name: "ranges", fields: {}, indexes: [] },
    }),
  ).toThrow(/conflicts with its persisted reference directory/);
});

it("advertises record operations for the actual representation", () => {
  const json = new JSONCodec(),
    segmented = new SegmentedCodec(),
    binary = new BinaryCodec(),
    schema: CollectionDefinition = {
      name: "items",
      fields: { id: { type: "number" as const }, label: { type: "string" as const } },
      indexes: [],
    },
    layout = compileLayout(schema);

  expect(json.records.capabilities().fieldDecode.kind).toBe("whole-record-projection");
  expect(json.records.capabilities().fieldRead.kind).toBe("whole-record");
  expect(segmented.records.capabilities().fieldRead.kind).toBe("whole-record");
  const segmentedRecord = segmented.records.encodeDetailed({ id: "1", label: "item" });
  expect(segmented.records.capabilities(segmentedRecord.representation).fieldRead.kind).toBe(
    "storage-ranges",
  );
  expect(binary.records.capabilities().fieldRead.kind).toBe("whole-record");
  const encoded = binary.records.encodeDetailed({ id: 1, label: "item" }, undefined, layout);
  expect(binary.records.capabilities(encoded.representation, layout).fieldRead.kind).toBe(
    "storage-ranges",
  );
  const compactLayout = compileLayout(schema, undefined, "compact"),
    compact = binary.records.encodeDetailed({ id: 1, label: "item" }, undefined, compactLayout);
  expect(binary.records.capabilities(compact.representation, compactLayout).fieldRead.kind).toBe(
    "whole-record",
  );
});

it("measures finalized Segmented bytes and enforces persisted read bounds", async () => {
  const codec = new SegmentedCodec(),
    document = { id: "1", value: "x".repeat(256) },
    encoded = codec.records.encodeDetailed(document);
  expect(encoded.preparedSize).toBe(encoded.bytes.byteLength);
  expect(encoded.serializedSize).toBe(encoded.persistedBytes.byteLength);
  expect(codec.records.serializedSize(document)).toBe(encoded.serializedSize);
  expect(encoded.serializedSize).toBeGreaterThan(encoded.preparedSize);

  const physical = createPhysicalStorage({}, SegmentedCodec).physical,
    schema = {
      name: "bounded",
      fields: {
        id: { type: "string" as const, primary: true },
        value: { type: "string" as const },
      },
      indexes: [],
    },
    limits = {
      ...DEFAULT_RESOURCE_LIMITS,
      maxDocumentBytes: 1024,
      maxStorageReadBytes: encoded.serializedSize - 1,
    };
  await expect(
    physical.records.prepareDocument(document, schema, undefined, limits),
  ).rejects.toThrow(/storageReadBytes/);
});

it("round-trips reference descriptors and pins the Binary v1 reference payload bytes", () => {
  const objectId = Uint8Array.from(Buffer.from("00000000000040008000000000000001", "hex")),
    recordDigest = "11".repeat(32),
    layoutIdentity = "22".repeat(32),
    metadataDigest = "33".repeat(32),
    pageDigest = "44".repeat(32),
    policy = {
      maxKeys: 4096,
      maxNodeBytes: 65536,
      leafBytes: 16384,
      internalBytes: 16384,
      targetOccupancy: 0.75,
    } as const,
    commit = {
      transactionId: "00000000-0000-4000-8000-000000000001",
      integrity: { algorithm: "sha-256" as const, digest: recordDigest },
    };

  for (const Codec of [JSONCodec, SegmentedCodec, BinaryCodec] as const) {
    const references = new Codec().references,
      object = {
        objectId,
        serializedSize: 1024,
        integrity: { algorithm: "sha-256" as const, digest: recordDigest },
        representation: {
          kind: "layout-bound" as const,
          layoutIdentity,
          metadataBytes: 52,
          metadataDigest,
        },
      },
      indexNode = {
        objectId,
        integrity: { algorithm: "sha-256" as const, digest: pageDigest },
        pagePolicy: policy,
      };
    expect(references.decodeObjectDescriptor(references.encodeObjectDescriptor(object))).toEqual(
      object,
    );
    expect(
      references.decodeIndexNodeDescriptor(references.encodeIndexNodeDescriptor(indexNode)),
    ).toEqual(indexNode);
    expect(references.decodeCommitDescriptor(references.encodeCommitDescriptor(commit))).toEqual(
      commit,
    );
  }

  const binary = new BinaryCodec().references,
    recordReference = binary.encodeObjectDescriptor({
      objectId,
      serializedSize: 0x123456,
      integrity: { algorithm: "sha-256", digest: recordDigest },
      representation: { kind: "layout-bound", layoutIdentity, metadataBytes: 52, metadataDigest },
    }),
    recordSize = Buffer.alloc(4),
    metadataSize = Buffer.alloc(4);
  recordSize.writeUInt32LE(0x123456);
  metadataSize.writeUInt32LE(52);
  expect(Buffer.from(recordReference)).toEqual(
    Buffer.concat([
      Buffer.of(2),
      objectId,
      Buffer.from(recordDigest, "hex"),
      Buffer.from(layoutIdentity, "hex"),
      recordSize,
      metadataSize,
      Buffer.from(metadataDigest, "hex"),
    ]),
  );
  expect(
    Buffer.from(
      binary.encodeIndexNodeDescriptor({
        objectId,
        integrity: { algorithm: "sha-256", digest: pageDigest },
        pagePolicy: policy,
      }),
    ),
  ).toEqual(
    Buffer.concat([
      objectId,
      Buffer.from(pageDigest, "hex"),
      Buffer.from(encodePagePolicy(policy)),
    ]),
  );
  expect(Buffer.from(binary.encodeCommitDescriptor(commit))).toEqual(
    Buffer.concat([objectId, Buffer.from(recordDigest, "hex")]),
  );
});

it("retains the injected page codec through APSE root, index and policy strategies", () => {
  class InstrumentedBinaryCodec extends BinaryCodec {}
  const physical = createPhysicalStorage(
    {
      storage: new MemoryStorageDriver(),
      physicalStorage: { strategy: "adaptive" as const },
    },
    InstrumentedBinaryCodec,
  ).physical;
  const policy = physical.indexes.resolvePagePolicy();

  expect(physical.indexes.pages).toBe(physical.codec.pages);
  expect(physical.indexes.forRoot?.(null).pages).toBe(physical.codec.pages);
  expect(physical.indexes.forIndex?.("value").pages).toBe(physical.codec.pages);
  expect(physical.indexes.withPolicy?.(policy).pages).toBe(physical.codec.pages);
});

it("selects built-in codecs by public identifier and keeps runtimes independent", async () => {
  const jsonStorage = new MemoryStorageDriver(),
    binaryStorage = new MemoryStorageDriver(),
    json = new DuraxisDatabase({ storage: jsonStorage, physicalCodec: "json" }),
    binary = new DuraxisDatabase({ storage: binaryStorage, physicalCodec: BinaryCodec });
  try {
    const schema = {
      name: "items",
      fields: { id: { type: "number" as const, primary: true } },
      indexes: [],
    };
    await json.defineCollection(schema);
    await binary.defineCollection(schema);
    await json.transaction((tx) => tx.insertDocument("items", { id: 1, value: "json" }));
    await binary.transaction((tx) => tx.insertDocument("items", { id: 1, value: "binary" }));
    expect((await json.queryAll({ collection: "items" })).map((row) => row.document)).toEqual([
      { value: "json" },
    ]);
    expect((await binary.queryAll({ collection: "items" })).map((row) => row.document)).toEqual([
      { value: "binary" },
    ]);
  } finally {
    await Promise.all([json.close(), binary.close()]);
  }
});

it("rejects explicit codec and legacy recordFormat selections before any storage write", () => {
  const storage = new MemoryStorageDriver();
  expect(
    () =>
      new DuraxisDatabase({
        storage,
        recordFormat: "json",
        physicalCodec: "json",
      }),
  ).toThrow(/cannot be configured together/);
  expect(storage.getMetrics().writes).toBe(0);
});

it("rejects the former CPSE Binary DBO1 composition before mutating it", async () => {
  const storage = new MemoryStorageDriver(),
    binary = new BinaryCodec(),
    oldManifest = binary.metadata.manifests.encode(
      {
        format: 1,
        transactionId: "",
        commitHead: null,
        primaryRoot: null,
        indexRoots: new Map(),
        catalog: new Map(),
      },
      { scope: "global" },
    );
  expect(() => binary.records.decode(new TextEncoder().encode("DBO1"))).toThrow(
    /legacy experimental DBO1.*unsupported/i,
  );
  await storage.put("__duraxis/v1/manifest", oldManifest, { condition: { type: "if-absent" } });
  const writes = storage.getMetrics().writes,
    database = new DuraxisDatabase({ storage, physicalCodec: BinaryCodec });
  try {
    await expect(database.getCollectionDefinitions()).rejects.toThrow(/codec identity is missing/i);
    expect(storage.getMetrics().writes).toBe(writes);
  } finally {
    await database.close();
  }
});

it("binds layout-backed APSE compositions to the persisted codec identity", async () => {
  class LayoutCodec extends BinaryCodec {
    public override readonly id = "test-layout-codec-v1";
    public override readonly formatIdentity = "test-layout-codec-v1";
  }
  const storage = new MemoryStorageDriver(),
    database = new DuraxisDatabase({
      storage,
      physicalStorage: { strategy: "adaptive" },
      physicalCodec: LayoutCodec,
    });
  await database.defineCollection({
    name: "identity",
    fields: { id: { type: "number", primary: true } },
    indexes: [],
  });
  await database.close();

  const writes = storage.getMetrics().writes,
    incompatible = new DuraxisDatabase({
      storage,
      physicalStorage: { strategy: "adaptive" },
      physicalCodec: BinaryCodec,
    });
  try {
    await expect(incompatible.getCollectionDefinitions()).rejects.toThrow(/codec identity/i);
    expect(storage.getMetrics().writes).toBe(writes);
  } finally {
    await incompatible.close();
  }
});

it("rejects corrupted APSE codec identity before storage mutation", async () => {
  const storage = new MemoryStorageDriver(),
    database = new DuraxisDatabase({
      storage,
      physicalStorage: { strategy: "adaptive" },
      physicalCodec: BinaryCodec,
    });
  await database.defineCollection({
    name: "identity",
    fields: { id: { type: "number", primary: true } },
    indexes: [],
  });
  await database.close();

  const manifestKey = "__duraxis/v1/manifest",
    originalGet = storage.get.bind(storage),
    original = await originalGet(manifestKey);
  if (!original) throw new Error("Missing APSE control head fixture");

  const binary = new BinaryCodec(),
    head = binary.metadata.controlHeads.decode(original.data, {
      scope: "namespace",
      namespace: "__duraxis/v1",
    });
  const persistedManifest = head.manifest;
  if (!persistedManifest || typeof persistedManifest !== "object")
    throw new Error("Invalid APSE manifest fixture");

  const corrupt = binary.metadata.controlHeads.encode(
    { ...head, manifest: { ...persistedManifest, codecIdentity: "corrupted-v1" } },
    { scope: "namespace", namespace: "__duraxis/v1" },
  );
  storage.get = async (key, options) => {
    const value = await originalGet(key, options);
    return key === manifestKey && value ? { ...value, data: corrupt } : value;
  };

  const writes = storage.getMetrics().writes,
    reopened = new DuraxisDatabase({
      storage,
      physicalStorage: { strategy: "adaptive" },
      physicalCodec: BinaryCodec,
    });
  try {
    await expect(reopened.getCollectionDefinitions()).rejects.toThrow(/codec identity/i);
    expect(storage.getMetrics().writes).toBe(writes);
  } finally {
    storage.get = originalGet;
    await reopened.close();
  }
});

it("reopens legacy APSE Binary manifests without a codec identity marker", async () => {
  const storage = new MemoryStorageDriver(),
    database = new DuraxisDatabase({
      storage,
      physicalStorage: { strategy: "adaptive" },
      physicalCodec: BinaryCodec,
    });
  await database.defineCollection({
    name: "legacy_identity",
    fields: { id: { type: "number", primary: true } },
    indexes: [],
  });
  await database.transaction((transaction) =>
    transaction.insertDocument("legacy_identity", { id: 1 }),
  );
  await database.close();

  const identityKey = "__duraxis/v1/composition",
    identity = await storage.get(identityKey);
  if (!identity) throw new Error("Missing initialized composition identity");
  expect(
    (
      await storage.delete(identityKey, {
        condition: { type: "if-version", version: identity.version },
      })
    ).success,
  ).toBe(true);

  const manifestKey = "__duraxis/v1/manifest",
    originalGet = storage.get.bind(storage),
    original = await originalGet(manifestKey);
  if (!original) throw new Error("Missing APSE control head fixture");
  const binary = new BinaryCodec(),
    head = binary.metadata.controlHeads.decode(original.data, {
      scope: "namespace",
      namespace: "__duraxis/v1",
    });
  const manifest = head.manifest;
  if (!manifest || typeof manifest !== "object") throw new Error("Invalid APSE manifest fixture");
  const { codecIdentity: _ignored, ...legacyManifest } = manifest,
    legacyBytes = binary.metadata.controlHeads.encode(
      { ...head, manifest: legacyManifest },
      { scope: "namespace", namespace: "__duraxis/v1" },
    );
  storage.get = async (key, options) => {
    const value = await originalGet(key, options);
    return key === manifestKey && value ? { ...value, data: legacyBytes } : value;
  };

  const reopened = new DuraxisDatabase({
    storage,
    physicalStorage: { strategy: "adaptive" },
    physicalCodec: BinaryCodec,
  });
  try {
    expect(await reopened.getDocument("legacy_identity", 1)).toEqual({});
  } finally {
    storage.get = originalGet;
    await reopened.close();
  }
});

it("checks the codec-independent composition identity before dispatching metadata decoding", async () => {
  const storage = new MemoryStorageDriver(),
    database = new DuraxisDatabase({ storage });
  await database.defineCollection({
    name: "admission",
    fields: { id: { type: "number", primary: true } },
    indexes: [],
  });
  await database.close();

  let decodeCalls = 0;
  class IncompatibleJSONCodec extends JSONCodec {
    public override readonly id = "incompatible-json-v1";
    public override readonly formatIdentity = "incompatible-json-v1";
    public override readonly metadata = (() => {
      const base = new JSONCodec().metadata;
      return {
        ...base,
        manifests: {
          ...base.manifests,
          decode: (...args: Parameters<typeof base.manifests.decode>) => {
            decodeCalls++;
            return base.manifests.decode(...args);
          },
        },
      };
    })();
  }
  const writes = storage.getMetrics().writes,
    incompatible = new DuraxisDatabase({ storage, physicalCodec: IncompatibleJSONCodec });
  try {
    await expect(incompatible.getCollectionDefinitions()).rejects.toThrow(/codec identity/i);
    expect(decodeCalls).toBe(0);
    expect(storage.getMetrics().writes).toBe(writes);
  } finally {
    await incompatible.close();
  }
});

it("recovers matching incomplete initialization and rejects a competing composition", async () => {
  const storage = new MemoryStorageDriver(),
    classic = createPhysicalStorage({ storage }, JSONCodec),
    adaptive = createPhysicalStorage(
      { storage, physicalStorage: { strategy: "adaptive" } },
      BinaryCodec,
    );
  if (!classic.physical.admit || !adaptive.physical.admit)
    throw new Error("Physical engine did not expose admission");

  await classic.physical.admit();
  const writes = storage.getMetrics().writes,
    marker = await storage.get("__duraxis/v1/composition");
  expect(marker).not.toBeNull();
  await classic.physical.admit();
  expect(storage.getMetrics().writes).toBe(writes);
  await expect(adaptive.physical.admit()).rejects.toThrow(/composition|identity/i);
  expect(storage.getMetrics().writes).toBe(writes);
  expect(await storage.get("__duraxis/v1/manifest")).toBeNull();
});

it("rejects a corrupted composition identity before writing", async () => {
  const storage = new MemoryStorageDriver(),
    database = new DuraxisDatabase({ storage });
  await database.defineCollection({
    name: "identity",
    fields: { id: { type: "number", primary: true } },
    indexes: [],
  });
  await database.close();
  const identityKey = "__duraxis/v1/composition",
    identity = await storage.get(identityKey);
  if (!identity) throw new Error("Missing composition identity");
  await storage.put(identityKey, new TextEncoder().encode('{"engineIdentity":"classic-v1"}'), {
    condition: { type: "if-version", version: identity.version },
  });
  const writes = storage.getMetrics().writes,
    reopened = new DuraxisDatabase({ storage });
  try {
    await expect(reopened.getCollectionDefinitions()).rejects.toThrow(/corrupted.*identity/i);
    expect(storage.getMetrics().writes).toBe(writes);
  } finally {
    await reopened.close();
  }
});

it("publishes one composition identity under matching and competing initialization", async () => {
  const storage = new MemoryStorageDriver(),
    classicA = createPhysicalStorage({ storage }, JSONCodec),
    classicB = createPhysicalStorage({ storage }, JSONCodec),
    adaptive = createPhysicalStorage(
      { storage, physicalStorage: { strategy: "adaptive" } },
      BinaryCodec,
    );
  const admitted = [classicA, classicB, adaptive].map((context) => {
    if (!context.physical.admit) throw new Error("Physical engine did not expose admission");
    return context.physical.admit();
  });
  const outcomes = await Promise.allSettled(admitted),
    fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled").length,
    rejected = outcomes.filter((outcome) => outcome.status === "rejected").length;
  expect(fulfilled).toBeGreaterThanOrEqual(1);
  expect(fulfilled).toBeLessThanOrEqual(2);
  expect(rejected).toBe(3 - fulfilled);
  const marker = await storage.get("__duraxis/v1/composition");
  if (!marker) throw new Error("Concurrent admission did not publish an identity");
  const identity = JSON.parse(new TextDecoder().decode(marker.data)) as {
    engineIdentity: string;
    codecFormatIdentity: string;
  };
  expect(
    identity.engineIdentity === "classic-v1" &&
      identity.codecFormatIdentity === "cpse-json-segmented-v1",
  ).toBe(fulfilled === 2);
  expect(await storage.list("__duraxis/v1/")).toHaveLength(1);
});

it.each([false, true] as const)(
  "measures cold and warm CPSE manifest reads for %s identity state",
  async (legacy) => {
    const storage = new MemoryStorageDriver(),
      namespace = legacy ? "legacy_read_counts" : "marked_read_counts",
      seeded = new DuraxisDatabase({ storage, namespace });
    await seeded.defineCollection({
      name: "reads",
      fields: { id: { type: "number", primary: true } },
      indexes: [],
    });
    await seeded.close();
    const manifestKey = `${namespace}/manifest`,
      identityKey = `${namespace}/composition`;
    if (legacy) {
      const identity = await storage.get(identityKey);
      if (!identity) throw new Error("Missing composition identity");
      await storage.delete(identityKey, {
        condition: { type: "if-version", version: identity.version },
      });
    }

    const originalGet = storage.get.bind(storage),
      counts = { identity: 0, manifest: 0 };
    storage.get = async (key, options) => {
      if (key === identityKey) counts.identity++;
      if (key === manifestKey) counts.manifest++;
      return originalGet(key, options);
    };

    const beforeAdmission = createPhysicalStorage({ storage, namespace }, JSONCodec);
    if (!beforeAdmission.physical.admit) throw new Error("Missing admission operation");
    await beforeAdmission.physical.admit();
    await storage.get(manifestKey);
    const before = { ...counts };
    counts.identity = 0;
    counts.manifest = 0;

    const reopened = new DuraxisDatabase({ storage, namespace });
    try {
      await reopened.getCollectionDefinitions();
      const cold = { ...counts };
      counts.identity = 0;
      counts.manifest = 0;
      await reopened.getCollectionDefinitions();
      const warm = { ...counts };

      expect(before).toEqual({ identity: 1, manifest: legacy ? 2 : 1 });
      expect(cold).toEqual({ identity: 1, manifest: 1 });
      expect(warm).toEqual({ identity: 1, manifest: 1 });
    } finally {
      storage.get = originalGet;
      await reopened.close();
    }
  },
);

it.each(["classic", "adaptive"] as const)(
  "reuses the admission-owned legacy manifest within %s storage-read limits",
  async (strategy) => {
    const storage = new MemoryStorageDriver(),
      namespace = `legacy_limit_${strategy}`,
      selected = strategy === "adaptive" ? BinaryCodec : JSONCodec,
      physicalStorage = strategy === "adaptive" ? { strategy: "adaptive" as const } : undefined,
      seeded = new DuraxisDatabase({
        storage,
        namespace,
        ...(physicalStorage ? { physicalStorage } : {}),
        physicalCodec: selected,
      });
    await seeded.defineCollection({
      name: "records",
      fields: { id: { type: "number", primary: true } },
      indexes: [],
    });
    await seeded.close();

    const manifestKey = `${namespace}/manifest`,
      identityKey = `${namespace}/composition`,
      manifest = await storage.get(manifestKey),
      identity = await storage.get(identityKey);
    if (!manifest || !identity) throw new Error("Missing seeded legacy composition");
    await storage.delete(identityKey, {
      condition: { type: "if-version", version: identity.version },
    });

    const exact = new DuraxisDatabase({
      storage,
      namespace,
      ...(physicalStorage ? { physicalStorage } : {}),
      physicalCodec: selected,
      resources: { maxStorageReadBytes: manifest.data.byteLength },
    });
    try {
      expect((await exact.getCollectionDefinitions()).map(({ name }) => name)).toContain("records");
    } finally {
      await exact.close();
    }

    const over = new DuraxisDatabase({
      storage,
      namespace,
      ...(physicalStorage ? { physicalStorage } : {}),
      physicalCodec: selected,
      resources: { maxStorageReadBytes: manifest.data.byteLength - 1 },
    });
    try {
      await expect(over.getCollectionDefinitions()).rejects.toThrow(/byte limit|storage read/i);
    } finally {
      await over.close();
    }
  },
);

it("cancels legacy composition admission through its snapshot owner", async () => {
  const storage = new MemoryStorageDriver(),
    seeded = new DuraxisDatabase({ storage });
  await seeded.defineCollection({
    name: "admission_cancel",
    fields: { id: { type: "number", primary: true } },
    indexes: [],
  });
  await seeded.close();
  const identityKey = "__duraxis/v1/composition",
    identity = await storage.get(identityKey);
  if (!identity) throw new Error("Missing seeded composition identity");
  await storage.delete(identityKey, {
    condition: { type: "if-version", version: identity.version },
  });

  const originalGet = storage.get.bind(storage);
  let admissionReadIntercepted = false,
    admissionStarted: (() => void) | undefined,
    capturedSignal: AbortSignal | undefined;
  const started = new Promise<void>((resolve) => (admissionStarted = resolve));
  storage.get = async (key, options) => {
    if (key === identityKey && !admissionReadIntercepted) {
      admissionReadIntercepted = true;
      const signal = options?.signal;
      capturedSignal = signal;
      admissionStarted?.();
      if (!signal) throw new Error("Admission read did not receive an operation signal");
      if (signal.aborted) throw signal.reason;
      await new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }
    return originalGet(key, options);
  };

  const reopened = new DuraxisDatabase({ storage }),
    operation = reopened.getCollectionDefinitions();
  try {
    await started;
    expect(capturedSignal).toBeDefined();
    const closing = reopened.close({ timeoutMs: 1000 });
    await expect(operation).rejects.toThrow();
    await closing;
    expect(await storage.get(identityKey)).toBeNull();
  } finally {
    storage.get = originalGet;
    await reopened.close();
  }
});

it("rejects snapshot admission at owner deadline while retaining ignored-abort I/O resources", async () => {
  const storage = new MemoryStorageDriver(),
    seeded = new DuraxisDatabase({ storage });
  await seeded.defineCollection({
    name: "deadline_admission",
    fields: { id: { type: "number", primary: true } },
    indexes: [],
  });
  await seeded.close();
  const identityKey = "__duraxis/v1/composition",
    identity = await storage.get(identityKey);
  if (!identity) throw new Error("Missing seeded composition identity");
  await storage.delete(identityKey, {
    condition: { type: "if-version", version: identity.version },
  });

  let releaseRead!: () => void, reportReadStarted!: () => void, reportReadSettled!: () => void;
  const readGate = new Promise<void>((resolve) => (releaseRead = resolve)),
    readStarted = new Promise<void>((resolve) => (reportReadStarted = resolve)),
    readSettled = new Promise<void>((resolve) => (reportReadSettled = resolve)),
    originalGet = storage.get.bind(storage);
  let held = false,
    operationSignal: AbortSignal | undefined;
  storage.get = async (key, options) => {
    if (key === identityKey && !held) {
      held = true;
      operationSignal = options?.signal;
      reportReadStarted();
      await readGate; // Deliberately ignores the AbortSignal until released below.
      reportReadSettled();
      return null;
    }
    return originalGet(key, options);
  };

  const database = new DuraxisDatabase({
    storage,
    resources: { maxSnapshotLifetimeMs: 60, maxStorageReadBytes: 1024 },
  });
  try {
    const operation = database.getCollectionDefinitions(),
      startedAt = performance.now();
    await readStarted;
    const result = await Promise.race([
      operation.then(
        () => "resolved" as const,
        () => "rejected" as const,
      ),
      new Promise<"late">((resolve) => setTimeout(() => resolve("late"), 300)),
    ]);
    expect(result).toBe("rejected");
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(40);
    expect(performance.now() - startedAt).toBeLessThan(300);
    expect(operationSignal?.aborted).toBe(true);
    expect(database.getMetrics().resources.current.pendingOperations).toBe(1);
    expect(database.getMetrics().resources.current.workingBytes).toBe(1024);

    releaseRead();
    await readSettled;
    await vi.waitFor(() => {
      expect(database.getMetrics().resources.current.pendingOperations).toBe(0);
      expect(database.getMetrics().resources.current.workingBytes).toBe(0);
    });
  } finally {
    releaseRead();
    storage.get = originalGet;
    await database.close();
  }
});

it.for(["classic", "adaptive"] as const)(
  "preserves and compares physical codec identity in %s transaction snapshots and rebases",
  async (strategy) => {
    const storage = new MemoryStorageDriver(),
      database = new DuraxisDatabase({
        storage,
        physicalStorage: { strategy },
        physicalCodec: BinaryCodec,
      });
    try {
      await database.defineCollection({
        name: "snapshot_identity",
        fields: { id: { type: "number", primary: true } },
        indexes: [],
      });
      let snapshot: Snapshot;
      const captured = new Error("capture prepared snapshot");
      await expect(
        database.transaction(async (transaction) => {
          snapshot = transaction.prepareForCommit().snapshot;
          expect(snapshot.manifest.physicalCodecIdentity).toBe("binary-v1");
          throw captured;
        }),
      ).rejects.toBe(captured);
      await database.transaction(async (transaction) => {
        await expect(
          transaction.validateRebase(
            {
              ...snapshot!,
              storageVersion: "same-generation-different-publication",
              manifest: { ...snapshot!.manifest, physicalCodecIdentity: "other-format-v1" },
            },
            false,
          ),
        ).rejects.toThrow("Data generation reused with inconsistent snapshot");
      });
    } finally {
      await database.close();
    }
  },
);

it("accepts a custom codec class directly through public database options", async () => {
  class CustomCodec extends JSONCodec {
    public override readonly id: string = "custom-json-v1";
  }
  const storage = new MemoryStorageDriver(),
    database = new DuraxisDatabase({ storage, physicalCodec: CustomCodec });
  try {
    await database.defineCollection({
      name: "custom",
      fields: { id: { type: "number", primary: true } },
      indexes: [],
    });
    await database.transaction((tx) => tx.insertDocument("custom", { id: 1, value: "works" }));
    expect(await database.getDocument("custom", 1)).toEqual({ value: "works" });
  } finally {
    await database.close();
  }
});

it("uses authenticated storage ranges for SegmentedCodec with CPSE and APSE", async () => {
  for (const strategy of ["classic", "adaptive"] as const) {
    const storage = new MemoryStorageDriver(),
      db = new DuraxisDatabase({
        storage,
        physicalCodec: SegmentedCodec,
        optimizer: {
          strategy: "cost-based",
          statistics: { autoAnalyze: false, persist: false },
          storageProfile: {
            ...STORAGE_COST_PROFILES.memory,
            requestCost: 0,
            randomReadCost: 0,
            readByteCost: 1,
            cpuUnitCost: 0,
          },
        },
        ...(strategy === "adaptive" ? { physicalStorage: { strategy: "adaptive" as const } } : {}),
      });
    try {
      await db.defineCollection({
        name: "range_items",
        fields: {
          id: { type: "number", primary: true },
          small: { type: "string" },
          large: { type: "string" },
        },
        indexes: [],
      });
      await db.transaction((tx) =>
        tx.insertDocument("range_items", {
          id: 1,
          small: "selected",
          large: "x".repeat(200_000),
        }),
      );
      const native = storage.getRange!.bind(storage),
        rangeRead = vi.fn(native);
      storage.getRange = rangeRead;
      expect(
        await db.queryAll({
          collection: "range_items",
          where: { type: "comparison", field: "$id", operator: "eq", value: 1 },
          projection: ["small"],
        }),
      ).toEqual([{ id: 1, document: { small: "selected" } }]);
      expect(rangeRead).toHaveBeenCalled();
      expect(
        rangeRead.mock.calls.reduce((total, [, range]) => total + range.length, 0),
      ).toBeLessThan(200_000);
    } finally {
      await db.close();
    }
  }
});

it("preserves prepared and persisted descriptors through both engines and skips opaque finalization", async () => {
  let finalizations = 0,
    preparations = 0;
  class FramedJsonCodec extends JSONCodec {
    public override readonly id = "framed-json-test-v1";
    public override readonly records: PhysicalCodec["records"];
    public constructor() {
      super();
      const base = new JSONCodec().records;
      this.records = Object.freeze({
        ...base,
        encodeDetailed(...args: Parameters<typeof base.encodeDetailed>) {
          preparations++;
          const prepared = base.encodeDetailed(...args),
            persistedBytes = Uint8Array.from([...prepared.bytes, 0x20]);
          return {
            ...prepared,
            persistedBytes,
            serializedSize: persistedBytes.byteLength,
            integrity: { algorithm: "sha-256" as const, digest: sha256(persistedBytes) },
          };
        },
        finalize() {
          finalizations++;
          throw new Error("descriptor-backed writes must use the finalized representation");
        },
      });
    }
  }

  const schema = {
    name: "lifecycle_items",
    fields: { id: { type: "number" as const, primary: true }, value: { type: "string" as const } },
    indexes: [],
  };
  for (const strategy of ["classic", "adaptive"] as const) {
    for (const Codec of [JSONCodec, SegmentedCodec, BinaryCodec] as const) {
      const storage = new MemoryStorageDriver(),
        physical = createPhysicalStorage(
          { physicalStorage: { strategy }, storage },
          new ResourceScope({ workingBytes: 512 * 1024 * 1024 }),
          Codec,
        ).physical,
        prepared = await physical.records.prepareDocument(
          { id: 1, value: `${strategy}-${Codec.name}` },
          schema,
          undefined,
          DEFAULT_RESOURCE_LIMITS,
        ),
        copied = physical.records.copyBytes(prepared),
        write = physical.records.planWrite(copied, true),
        persisted = write.encode(),
        reference = write.reference(persisted);

      await physical.records.verifyReference(reference, persisted, {
        storage,
      });
      expect(physical.records.decode(persisted)).toEqual({
        id: 1,
        value: `${strategy}-${Codec.name}`,
      });

      const opaque = Uint8Array.of(0x01, 0x02, 0x03),
        opaqueWrite = physical.records.planWrite(opaque, false);
      expect(opaqueWrite.encode()).toEqual(opaque);
    }
  }

  for (const strategy of ["classic", "adaptive"] as const) {
    const storage = new MemoryStorageDriver(),
      physical = createPhysicalStorage(
        { physicalStorage: { strategy }, storage },
        new ResourceScope({ workingBytes: 512 * 1024 * 1024 }),
        FramedJsonCodec,
      ).physical,
      prepared = await physical.records.prepareDocument(
        { id: 2, value: "distinct persisted representation" },
        schema,
        undefined,
        DEFAULT_RESOURCE_LIMITS,
      ),
      copied = physical.records.copyBytes(prepared),
      write = physical.records.planWrite(copied, true),
      persisted = write.encode(),
      reference = write.reference(persisted);

    expect(persisted).not.toEqual(prepared);
    await physical.records.verifyReference(reference, persisted, { storage });
    expect(physical.records.decode(persisted)).toEqual({
      id: 2,
      value: "distinct persisted representation",
    });
    const opaque = Uint8Array.of(0x04, 0x05),
      opaqueWrite = physical.records.planWrite(opaque, false);
    expect(opaqueWrite.encode()).toEqual(opaque);
  }
  expect(preparations).toBe(2);
  expect(finalizations).toBe(0);
});

it("commits and reopens a custom finalized representation through both engines", async () => {
  const calls = { finalizations: 0, decodes: 0 };
  class FinalizedJsonCodec extends JSONCodec {
    public override readonly id = "committed-finalized-json-test-v1";
    public override readonly formatIdentity = "committed-finalized-json-test-v1";
    public override readonly records: PhysicalCodec["records"];
    public constructor() {
      super();
      const base = new JSONCodec().records,
        trailer = Uint8Array.of(0x7e, 0x31),
        strip = (bytes: Uint8Array) => {
          return bytes.byteLength >= trailer.byteLength &&
            trailer.every(
              (byte, index) => bytes[bytes.byteLength - trailer.byteLength + index] === byte,
            )
            ? bytes.subarray(0, bytes.byteLength - trailer.byteLength)
            : bytes;
        };
      this.records = Object.freeze({
        ...base,
        finalize(bytes: Uint8Array) {
          calls.finalizations++;
          const persisted = new Uint8Array(bytes.byteLength + trailer.byteLength);
          persisted.set(bytes);
          persisted.set(trailer, bytes.byteLength);
          return persisted;
        },
        finalizationWorkingBytes(bytes: Uint8Array) {
          return bytes.byteLength + trailer.byteLength;
        },
        encodeDetailed(...args: Parameters<typeof base.encodeDetailed>) {
          const prepared = base.encodeDetailed(...args),
            persistedBytes = this.finalize(prepared.bytes);
          return {
            ...prepared,
            persistedBytes,
            serializedSize: persistedBytes.byteLength,
            integrity: { algorithm: "sha-256" as const, digest: sha256(persistedBytes) },
            representation: {
              kind: "self-describing" as const,
              formatIdentity: "committed-finalized-json-test-v1",
            },
          };
        },
        decode(
          bytes: Uint8Array,
          schema?: Parameters<typeof base.decode>[1],
          layout?: unknown,
          maximum?: number,
          reference?: Parameters<typeof base.decode>[4],
          context?: Parameters<typeof base.decode>[5],
        ) {
          calls.decodes++;
          return base.decode(strip(bytes), schema, layout, maximum, reference, context);
        },
      });
    }
  }

  for (const strategy of ["classic", "adaptive"] as const) {
    const storage = new MemoryStorageDriver(),
      options = {
        storage,
        physicalCodec: FinalizedJsonCodec,
        ...(strategy === "adaptive" ? { physicalStorage: { strategy } } : {}),
      },
      first = new DuraxisDatabase(options);
    await first.defineCollection({
      name: "finalized_items",
      fields: { id: { type: "number" as const, primary: true }, body: { type: "string" as const } },
      indexes: [],
    });
    await first.transaction((transaction) =>
      transaction.insertDocument("finalized_items", { id: 1, body: "persisted after finalize" }),
    );
    await first.close();

    const objectPrefix = createPhysicalStorage(options).objectPrefix,
      persistedRecords = await storage.list(objectPrefix);
    expect(persistedRecords.length).toBeGreaterThan(0);
    for (const { key } of persistedRecords) {
      const object = await storage.get(key);
      expect(object).not.toBeNull();
      expect(object!.data.subarray(-2)).toEqual(Uint8Array.of(0x7e, 0x31));
    }

    const beforeReopen = calls.decodes,
      reopened = new DuraxisDatabase(options);
    try {
      expect(await reopened.getDocument("finalized_items", 1)).toEqual({
        body: "persisted after finalize",
      });
      expect(calls.decodes).toBeGreaterThan(beforeReopen);
    } finally {
      await reopened.close();
    }
  }
  expect(calls.finalizations).toBe(2);
});

it("supports mixed self-describing and layout-bound records through committed reopen reads", async () => {
  const isSelfDescribing = (
    value: unknown,
  ): value is Extract<RecordEncodingRepresentation, { kind: "self-describing" }> => {
    if (!value || typeof value !== "object") return false;
    const kind = Reflect.get(value, "kind"),
      identity = Reflect.get(value, "formatIdentity"),
      selective = Reflect.get(value, "selectiveRead");
    return (
      kind === "self-describing" &&
      typeof identity === "string" &&
      (selective === undefined ||
        (!!selective &&
          typeof selective === "object" &&
          Reflect.get(selective, "kind") === "authenticated-directory" &&
          Number.isSafeInteger(Reflect.get(selective, "offset")) &&
          Number.isSafeInteger(Reflect.get(selective, "length")) &&
          typeof Reflect.get(selective, "digest") === "string"))
    );
  };
  class MixedRepresentationCodec implements PhysicalCodec {
    public readonly id = "mixed-representation-test-v1";
    public readonly formatIdentity = "mixed-representation-test-v1";
    public readonly pages: PhysicalCodec["pages"];
    public readonly metadata: PhysicalCodec["metadata"];
    public readonly layouts: NonNullable<PhysicalCodec["layouts"]>;
    public readonly records: PhysicalCodec["records"];
    public readonly references: PhysicalCodec["references"];
    public constructor() {
      const binaryCodec = new BinaryCodec(),
        binary = binaryCodec.records,
        json = new JSONCodec().records,
        references = binaryCodec.references,
        binarySuffix = references.objectSuffix;
      this.pages = binaryCodec.pages;
      this.metadata = binaryCodec.metadata;
      this.layouts = binaryCodec.layouts;
      const mixedReferences: PhysicalCodec["references"] = Object.freeze({
        ...references,
        encodeObjectDescriptor(value: ObjectReferenceDescriptor) {
          return value.representation.kind === "self-describing"
            ? new TextEncoder().encode(
                JSON.stringify({
                  objectId: Buffer.from(value.objectId).toString("base64url"),
                  serializedSize: value.serializedSize,
                  integrity: value.integrity,
                  representation: value.representation,
                }),
              )
            : references.encodeObjectDescriptor(value);
        },
        decodeObjectDescriptor(bytes: Uint8Array): ObjectReferenceDescriptor {
          if (bytes[0] !== 0x7b) return references.decodeObjectDescriptor(bytes);
          const value: unknown = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          );
          if (!value || typeof value !== "object")
            throw new Error("Invalid mixed object descriptor");
          const objectId = Reflect.get(value, "objectId"),
            serializedSize = Reflect.get(value, "serializedSize"),
            integrity = Reflect.get(value, "integrity"),
            representation = Reflect.get(value, "representation"),
            digest =
              integrity && typeof integrity === "object"
                ? Reflect.get(integrity, "digest")
                : undefined;
          if (
            typeof objectId !== "string" ||
            typeof serializedSize !== "number" ||
            !Number.isSafeInteger(serializedSize) ||
            !integrity ||
            typeof integrity !== "object" ||
            Reflect.get(integrity, "algorithm") !== "sha-256" ||
            typeof digest !== "string" ||
            !isSelfDescribing(representation)
          )
            throw new Error("Invalid mixed object descriptor");
          const id = Buffer.from(objectId, "base64url");
          if (id.byteLength !== 16 || id.toString("base64url") !== objectId)
            throw new Error("Invalid mixed object identity");
          return {
            objectId: Uint8Array.from(id),
            serializedSize,
            integrity: {
              algorithm: "sha-256" as const,
              digest,
            },
            representation,
          };
        },
        objectSuffix: {
          kind: "supported" as const,
          create(bytes: Uint8Array, representation?: RecordEncodingRepresentation) {
            if (representation?.kind === "self-describing")
              return `mixed~${Buffer.from(JSON.stringify(representation)).toString("base64url")}~${bytes.byteLength}`;
            return binarySuffix.kind === "supported"
              ? binarySuffix.create(bytes, representation)
              : undefined;
          },
          parse(suffix: string) {
            const match = /^mixed~([A-Za-z0-9_-]+)~([1-9][0-9]{0,9})$/.exec(suffix);
            if (match) {
              const encoded = Buffer.from(match[1]!, "base64url"),
                representation: unknown = JSON.parse(encoded.toString("utf8"));
              if (encoded.toString("base64url") !== match[1] || !isSelfDescribing(representation))
                throw new Error("Invalid mixed record reference");
              return {
                serializedSize: Number(match[2]),
                metadataSize: 0,
                representation,
              };
            }
            if (binarySuffix.kind !== "supported") throw new Error("Unsupported binary reference");
            return binarySuffix.parse(suffix);
          },
          verify(suffix: string | undefined, bytes: Uint8Array) {
            if (suffix?.startsWith("mixed~")) {
              const match = /^mixed~[A-Za-z0-9_-]+~([1-9][0-9]{0,9})$/.exec(suffix);
              if (!match || Number(match[1]) !== bytes.byteLength)
                throw new Error("Mixed record reference size mismatch");
              return;
            }
            if (binarySuffix.kind === "supported") binarySuffix.verify(suffix, bytes);
          },
        },
      });
      this.references = mixedReferences;
      this.records = Object.freeze({
        ...binary,
        capabilities(representation?: Parameters<typeof binary.capabilities>[0], layout?: unknown) {
          return representation?.kind === "self-describing"
            ? json.capabilities(representation, layout)
            : binary.capabilities(representation, layout);
        },
        encodeDetailed(...args: Parameters<typeof binary.encodeDetailed>) {
          const [document] = args;
          return document.value === "self"
            ? json.encodeDetailed(...args)
            : binary.encodeDetailed(...args);
        },
        decode(
          bytes: Uint8Array,
          schema?: Parameters<typeof binary.decode>[1],
          layout?: unknown,
          maxBytes?: number,
          reference?: Parameters<typeof binary.decode>[4],
        ) {
          return reference?.representation.kind === "self-describing"
            ? json.decode(bytes, schema, layout, maxBytes, reference)
            : binary.decode(bytes, schema, layout, maxBytes, reference);
        },
        verifyReference(
          reference: Parameters<typeof binary.verifyReference>[0],
          bytes: Uint8Array,
        ) {
          return typeof reference !== "string" &&
            reference.representation.kind === "self-describing"
            ? json.verifyReference(reference, bytes)
            : binary.verifyReference(reference, bytes);
        },
        planStorageRead(...args: Parameters<typeof binary.planStorageRead>) {
          return args[0] &&
            typeof args[0] !== "string" &&
            args[0].representation.kind === "self-describing"
            ? json.planStorageRead(...args)
            : binary.planStorageRead(...args);
        },
        decodeFields(...args: Parameters<typeof binary.decodeFields>) {
          return Buffer.from(args[0].subarray(0, 4)).toString("ascii") === "DBF1"
            ? binary.decodeFields(...args)
            : json.decodeFields(...args);
        },
      });
    }
  }

  const schema = {
    name: "mixed_records",
    fields: { id: { type: "number" as const, primary: true }, value: { type: "string" as const } },
    indexes: [],
  };
  for (const strategy of ["classic", "adaptive"] as const) {
    const storage = new MemoryStorageDriver(),
      first =
        strategy === "adaptive"
          ? new DuraxisDatabase({
              storage,
              physicalCodec: MixedRepresentationCodec,
              physicalStorage: { strategy: "adaptive" },
            })
          : new DuraxisDatabase({ storage, physicalCodec: MixedRepresentationCodec });
    try {
      await first.defineCollection(schema);
      await first.transaction(async (tx) => {
        await tx.insertDocument("mixed_records", { id: 1, value: "self" });
        await tx.insertDocument("mixed_records", { id: 2, value: "layout" });
      });
    } finally {
      await first.close();
    }
    const reopened =
      strategy === "adaptive"
        ? new DuraxisDatabase({
            storage,
            physicalCodec: MixedRepresentationCodec,
            physicalStorage: { strategy: "adaptive" },
          })
        : new DuraxisDatabase({ storage, physicalCodec: MixedRepresentationCodec });
    try {
      expect(await reopened.getDocument("mixed_records", 1)).toEqual({ value: "self" });
      expect(await reopened.getDocument("mixed_records", 2)).toEqual({ value: "layout" });
    } finally {
      await reopened.close();
    }
  }
});

it("keys committed-write reuse by owned persisted bytes and authenticated representation", async () => {
  let sequence = 0;
  class VariableFramingCodec extends JSONCodec {
    public override readonly id = "variable-framing-test-v1";
    public override readonly records: PhysicalCodec["records"];
    public constructor() {
      super();
      const base = new JSONCodec().records;
      this.records = Object.freeze({
        ...base,
        encodeDetailed(...args: Parameters<typeof base.encodeDetailed>) {
          const encoded = base.encodeDetailed(...args),
            persistedBytes = Uint8Array.from([
              ...encoded.bytes,
              ...new TextEncoder().encode(" ".repeat(++sequence)),
            ]);
          return {
            ...encoded,
            persistedBytes,
            serializedSize: persistedBytes.byteLength,
            integrity: { algorithm: "sha-256" as const, digest: sha256(persistedBytes) },
          };
        },
      });
    }
  }
  const storage = new MemoryStorageDriver(),
    physical = createPhysicalStorage({ storage }, VariableFramingCodec).physical,
    schema = {
      name: "cache_identity",
      fields: { id: { type: "number" as const, primary: true } },
      indexes: [],
    },
    document = { id: 1 },
    first = await physical.records.prepareDocument(
      document,
      schema,
      undefined,
      DEFAULT_RESOURCE_LIMITS,
    ),
    firstCopy = physical.records.copyBytes(first),
    firstPlan = physical.records.planWrite(firstCopy, true),
    second = await physical.records.prepareDocument(
      document,
      schema,
      undefined,
      DEFAULT_RESOURCE_LIMITS,
    ),
    secondPlan = physical.records.planWrite(second, true);

  expect(first).toEqual(second);
  expect(firstPlan.cacheKey).not.toBe(secondPlan.cacheKey);
  const persisted = firstPlan.encode();
  firstCopy.fill(0);
  expect(firstPlan.encode()).toEqual(persisted);
  const reference = firstPlan.reference(persisted);
  await physical.records.verifyReference(reference, persisted, { storage });
  expect(physical.records.decode(persisted)).toEqual(document);
});

it("uses a custom codec's serialized-field decode operation after one full verified read", async () => {
  let fieldDecodes = 0,
    fullDecodes = 0,
    validationCalls = 0,
    failSelectiveDecode = false;
  class SelectiveJsonCodec extends JSONCodec {
    public override readonly id: string = "custom-selective-json-v1";
    public override readonly records = (() => {
      const base = new JSONCodec().records;
      return Object.freeze({
        ...base,
        capabilities(
          representation?: Parameters<PhysicalCodec["records"]["capabilities"]>[0],
          layout?: unknown,
        ) {
          return {
            ...base.capabilities(representation, layout),
            validation: { kind: "independent-structure" as const },
            fieldDecode: { kind: "serialized-field-selective" as const, layoutRequired: false },
          };
        },
        validate(bytes: Uint8Array, context?: Parameters<PhysicalCodec["records"]["validate"]>[1]) {
          validationCalls++;
          expect(context?.schema?.name).toBe("selective_items");
          expect(context?.authenticatedReference).toBeDefined();
          expect(context?.limits?.logicalDocumentBytes).toBeGreaterThan(0);
          expect(context?.limits?.persistedBytes).toBeGreaterThan(0);
          const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
          if (value === null || typeof value !== "object" || Array.isArray(value))
            throw new Error("Invalid custom record structure");
          return { kind: "structural-only" as const };
        },
        decode(
          bytes: Uint8Array,
          schema?: Parameters<PhysicalCodec["records"]["decode"]>[1],
          layout?: unknown,
          maximum?: number,
          reference?: Parameters<PhysicalCodec["records"]["decode"]>[4],
        ) {
          fullDecodes++;
          return base.decode(bytes, schema, layout, maximum, reference);
        },
        decodeFields(
          bytes: Uint8Array,
          fields: readonly string[],
          schema?: Parameters<PhysicalCodec["records"]["decodeFields"]>[2],
          layout?: unknown,
          context?: Parameters<PhysicalCodec["records"]["decodeFields"]>[4],
        ) {
          fieldDecodes++;
          if (failSelectiveDecode) throw new Error("selective decode failed");
          expect(schema?.name).toBe("selective_items");
          expect(context?.schema).toBe(schema);
          expect(context?.layout).toBe(layout);
          expect(context?.reference ?? context?.authenticatedReference).toBeDefined();
          expect(context?.authenticatedReference).toBeDefined();
          expect(context?.limits?.logicalDocumentBytes).toBeGreaterThan(0);
          expect(context?.limits?.persistedBytes).toBeGreaterThan(0);
          const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
          if (value === null || typeof value !== "object" || Array.isArray(value))
            throw new Error("Invalid custom record structure");
          const document = Object.fromEntries(Object.entries(value));
          return new Map(
            fields
              .filter((field) => Object.hasOwn(document, field))
              .map((field) => [field, document[field]]),
          );
        },
      });
    })();
  }
  const storage = new MemoryStorageDriver(),
    db = new DuraxisDatabase({
      storage,
      physicalCodec: SelectiveJsonCodec,
      optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } },
    });
  try {
    await db.defineCollection({
      name: "selective_items",
      fields: {
        id: { type: "number", primary: true },
        keep: { type: "string" },
        drop: { type: "string" },
      },
      indexes: [],
    });
    await db.transaction((tx) =>
      tx.insertDocument("selective_items", { id: 1, keep: "yes", drop: "x".repeat(100_000) }),
    );
    fullDecodes = 0;
    fieldDecodes = 0;
    validationCalls = 0;
    expect(
      await db.queryAll({
        collection: "selective_items",
        where: { type: "comparison", field: "$id", operator: "eq", value: 1 },
        projection: ["keep"],
      }),
    ).toEqual([{ id: 1, document: { keep: "yes" } }]);
    expect(validationCalls).toBeGreaterThan(0);
    expect(fieldDecodes).toBe(1);
    expect(fullDecodes).toBe(0);
    failSelectiveDecode = true;
    await expect(
      db.queryAll({
        collection: "selective_items",
        where: { type: "comparison", field: "$id", operator: "eq", value: 1 },
        projection: ["keep"],
      }),
    ).rejects.toThrow("selective decode failed");
    expect(fullDecodes).toBe(0);
  } finally {
    await db.close();
  }
});

it("reuses the document produced by mandatory full-record validation", async () => {
  let fullDecodes = 0;
  class DecodeOnceJsonCodec extends JSONCodec {
    public override readonly id = "custom-decode-once-json-v1";
    public override readonly records = (() => {
      const base = new JSONCodec().records,
        decode: typeof base.decode = (bytes, schema, layout, maximum, reference) => {
          fullDecodes++;
          return base.decode(bytes, schema, layout, maximum, reference);
        };
      return Object.freeze({
        ...base,
        decode,
        validate(bytes: Uint8Array, context?: Parameters<PhysicalCodec["records"]["validate"]>[1]) {
          return {
            kind: "decoded-document" as const,
            document: decode(
              bytes,
              context?.schema,
              context?.layout,
              context?.limits?.logicalDocumentBytes,
              context?.reference,
            ),
          };
        },
      });
    })();
  }
  const storage = new MemoryStorageDriver(),
    physical = createClassicEngine({}, new DecodeOnceJsonCodec()),
    schema: CollectionDefinition = {
      name: "decode_once",
      fields: { id: { type: "number", primary: true }, value: { type: "string" } },
      indexes: [],
    },
    document = { id: 1, value: "validated once" },
    prepared = await physical.physical.records.prepareDocument(document, schema, undefined, {
      ...DEFAULT_RESOURCE_LIMITS,
      maxDocumentBytes: 1000,
      maxStorageReadBytes: 1000,
    }),
    plan = physical.physical.records.planWrite(prepared, true),
    persisted = plan.encode(),
    reference = plan.reference(persisted);
  await storage.put(reference, persisted, { condition: { type: "if-absent" } });
  await physical.physical.records.verifyStored!(reference, persisted, { storage, schema });
  expect(physical.physical.records.decode(persisted, 1000, { schema })).toEqual(document);
  expect(fullDecodes).toBe(1);
});
