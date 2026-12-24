import { describe, expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { JSONCodec } from "../../physical/codecs/json/json-codec.js";
import { SegmentedCodec } from "../../physical/codecs/segmented/segmented-codec.js";
import { BinaryCodec } from "../../physical/codecs/binary/binary-codec.js";
import { createPhysicalStorage } from "../../physical/composition/physical-storage-factory.js";
import { DEFAULT_RESOURCE_LIMITS, ResourceScope } from "../../resources/resource-manager.js";
import { compileLayout } from "../../physical/codecs/binary/layout-format.js";
import type { PhysicalCodec } from "../../physical/contracts/physical-codec.js";
import type { CollectionDefinition } from "../../catalog/collection-schema-model.js";
import { sha256 } from "../../integrity/integrity.js";

const schema: CollectionDefinition = {
  name: "bounded_records",
  fields: { id: { type: "number", primary: true }, value: { type: "string" } },
  indexes: [],
};

const builtIns = [JSONCodec, SegmentedCodec, BinaryCodec] as const;

describe("independent record size limits", () => {
  it("admits valid legacy segmented bytes through JSONCodec when framing exceeds the logical limit", () => {
    const document = { id: 1, value: "x" },
      segmented = new SegmentedCodec(),
      encoded = segmented.records.encodeDetailed(document),
      logicalLimit = encoded.logicalSize;

    expect(encoded.serializedSize).toBeGreaterThan(logicalLimit);
    const decoded = new JSONCodec().records.decode(
      encoded.persistedBytes,
      undefined,
      undefined,
      logicalLimit,
      {
        serializedSize: encoded.serializedSize,
        integrity: encoded.integrity,
        representation: encoded.representation,
      },
      {
        limits: { logicalDocumentBytes: logicalLimit, persistedBytes: encoded.serializedSize },
      },
    );
    expect(decoded).toEqual(document);
    expect(() =>
      new JSONCodec().records.decode(
        encoded.persistedBytes,
        undefined,
        undefined,
        logicalLimit,
        undefined,
        { limits: { logicalDocumentBytes: logicalLimit, persistedBytes: logicalLimit } },
      ),
    ).toThrow(/storageReadBytes/);
  });

  it("enforces exact logical limits and rejects limit plus one for every built-in codec", () => {
    const document = { id: 1, value: "x" },
      layout = compileLayout(schema, undefined, "compact");
    for (const Codec of builtIns) {
      const codec = new Codec(),
        recordLayout = Codec === BinaryCodec ? layout : undefined,
        encoded = codec.records.encodeDetailed(document, schema, recordLayout),
        logicalBytes = encoded.logicalSize,
        reference = {
          serializedSize: encoded.serializedSize,
          integrity: encoded.integrity,
          representation: encoded.representation,
        };
      expect(
        codec.records.decode(
          encoded.persistedBytes,
          schema,
          recordLayout,
          logicalBytes,
          reference,
          {
            limits: { logicalDocumentBytes: logicalBytes, persistedBytes: encoded.serializedSize },
          },
        ),
      ).toEqual(document);
      expect(() =>
        codec.records.decode(
          encoded.persistedBytes,
          schema,
          recordLayout,
          logicalBytes - 1,
          reference,
          {
            limits: {
              logicalDocumentBytes: logicalBytes - 1,
              persistedBytes: encoded.serializedSize,
            },
          },
        ),
      ).toThrow(/documentBytes/);
    }
  });

  it.each(["classic", "adaptive"] as const)(
    "%s plans and decodes all built-in persisted representations within the storage limit",
    async (strategy) => {
      for (const Codec of builtIns) {
        const storage = new MemoryStorageDriver(),
          physical = createPhysicalStorage(
            { physicalStorage: { strategy }, storage },
            new ResourceScope({ workingBytes: 16 * 1024 * 1024 }),
            Codec,
          ).physical,
          limits = {
            ...DEFAULT_RESOURCE_LIMITS,
            maxDocumentBytes: 128,
            maxStorageReadBytes: 4096,
          },
          document = { id: 1, value: `${Codec.name} record` },
          prepared = await physical.records.prepareDocument(document, schema, undefined, limits),
          write = physical.records.planWrite(prepared, true),
          persisted = write.encode(),
          reference = write.reference(persisted);

        await physical.records.verifyReference(reference, persisted, { storage, schema });
        const plan = await physical.records.planRead(reference, 128, 4096, {
          storage,
          schema,
          limits: {
            logicalDocumentBytes: 128,
            persistedBytes: 4096,
            structuralDepth: limits.maxDocumentDepth,
          },
        });
        expect(plan.maxBytes).toBeLessThanOrEqual(4096);
        expect(physical.records.decode(persisted, 128, plan.decoding)).toEqual(document);
        const tooSmallLimit = persisted.byteLength - 1;
        if (plan.maxBytes === persisted.byteLength)
          await expect(
            Promise.resolve().then(() =>
              physical.records.planRead(reference, 128, tooSmallLimit, { storage, schema }),
            ),
          ).rejects.toThrow(/storageReadBytes/);
        else {
          const boundedPlan = await physical.records.planRead(reference, 128, tooSmallLimit, {
            storage,
            schema,
          });
          expect(boundedPlan.maxBytes).toBe(tooSmallLimit);
          expect(() => physical.records.decode(persisted, 128, boundedPlan.decoding)).toThrow(
            /storageReadBytes/,
          );
        }
      }
    },
  );

  it("rejects inconsistent codec size declarations before retaining a prepared record", async () => {
    class InvalidSizeCodec extends JSONCodec {
      public override readonly records: PhysicalCodec["records"] = Object.freeze({
        ...new JSONCodec().records,
        encodeDetailed(...args: Parameters<PhysicalCodec["records"]["encodeDetailed"]>) {
          const descriptor = new JSONCodec().records.encodeDetailed(...args);
          return { ...descriptor, serializedSize: descriptor.serializedSize + 1 };
        },
      });
    }
    const physical = createPhysicalStorage({}, InvalidSizeCodec).physical;
    await expect(
      physical.records.prepareDocument({ id: 1, value: "bad size" }, schema, undefined, {
        ...DEFAULT_RESOURCE_LIMITS,
      }),
    ).rejects.toThrow(/serializedSize disagrees with persisted bytes/);
  });

  it("admits custom prepared and persisted sizes independently within their own limits", async () => {
    class FramedCodec extends JSONCodec {
      public override readonly id = "size-limit-framed-v1";
      public override readonly records: PhysicalCodec["records"] = Object.freeze({
        ...new JSONCodec().records,
        encodeDetailed(...args: Parameters<PhysicalCodec["records"]["encodeDetailed"]>) {
          const descriptor = new JSONCodec().records.encodeDetailed(...args),
            persistedBytes = Uint8Array.from([
              ...descriptor.bytes,
              ...new TextEncoder().encode(" ".repeat(48)),
            ]);
          return {
            ...descriptor,
            persistedBytes,
            serializedSize: persistedBytes.byteLength,
            integrity: { algorithm: "sha-256" as const, digest: sha256(persistedBytes) },
          };
        },
        decode(...args: Parameters<PhysicalCodec["records"]["decode"]>) {
          const [bytes, schema, layout, maximum, reference, context] = args;
          if (bytes.byteLength < 48) throw new Error("Invalid test frame");
          return new JSONCodec().records.decode(
            bytes.subarray(0, bytes.byteLength - 48),
            schema,
            layout,
            maximum,
            reference,
            context,
          );
        },
      });
    }
    const storage = new MemoryStorageDriver(),
      physical = createPhysicalStorage({ storage }, FramedCodec).physical,
      document = { id: 1, value: "framed" },
      logicalBytes = new JSONCodec().records.logicalSize(document),
      prepared = await physical.records.prepareDocument(document, schema, undefined, {
        ...DEFAULT_RESOURCE_LIMITS,
        maxDocumentBytes: logicalBytes,
        maxStorageReadBytes: logicalBytes + 128,
      }),
      write = physical.records.planWrite(prepared, true),
      persisted = write.encode();

    expect(persisted.byteLength).toBeGreaterThan(logicalBytes);
    expect(persisted.byteLength).toBeLessThanOrEqual(logicalBytes + 128);
    await physical.records.verifyReference(write.reference(persisted), persisted, {
      storage,
      schema,
    });
    expect(
      physical.records.decode(persisted, logicalBytes, {
        schema,
        limits: {
          logicalDocumentBytes: logicalBytes,
          persistedBytes: logicalBytes + 128,
          structuralDepth: DEFAULT_RESOURCE_LIMITS.maxDocumentDepth,
        },
      }),
    ).toEqual(document);
  });

  it("rejects invalid codec resource bounds before invoking encoding", async () => {
    let encodeCalls = 0;
    class InvalidBoundsCodec extends JSONCodec {
      public override readonly records: PhysicalCodec["records"] = Object.freeze({
        ...new JSONCodec().records,
        resourceBounds() {
          return {
            retainedBytes: Number.POSITIVE_INFINITY,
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
    expect(() => createPhysicalStorage({}, InvalidBoundsCodec)).toThrow(/resource bounds/);
    expect(encodeCalls).toBe(0);
  });

  it("enforces logical and structural limits when no resource scope is supplied", async () => {
    const physical = createPhysicalStorage({}).physical,
      storage = new MemoryStorageDriver(),
      document = { id: 1, value: "x".repeat(96) },
      encoded = new JSONCodec().records.encodeDetailed(document),
      context = {
        storage,
        schema,
        authenticatedReference: "trusted-reference",
        limits: {
          logicalDocumentBytes: encoded.logicalSize - 1,
          persistedBytes: encoded.serializedSize,
          structuralBytes: 4096,
          structuralDepth: 8,
        },
      };
    await expect(physical.records.validateRecord(encoded.persistedBytes, context)).rejects.toThrow(
      /documentBytes/,
    );

    let nested: unknown = "leaf";
    for (let depth = 0; depth < 12; depth++) nested = { child: nested };
    const deep = { id: 1, value: nested },
      deepBytes = new JSONCodec().records.encodeDetailed(deep).persistedBytes;
    await expect(
      physical.records.validateRecord(deepBytes, {
        storage,
        schema,
        authenticatedReference: "trusted-deep-reference",
        limits: {
          logicalDocumentBytes: DEFAULT_RESOURCE_LIMITS.maxDocumentBytes,
          persistedBytes: DEFAULT_RESOURCE_LIMITS.maxStorageReadBytes,
          structuralBytes: 4096,
          structuralDepth: 8,
        },
      }),
    ).rejects.toThrow(/documentDepth/);
  });
});
