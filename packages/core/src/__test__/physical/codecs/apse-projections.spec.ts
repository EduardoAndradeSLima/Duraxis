import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { createClassicEngine } from "../../../physical/strategies/classic/classic-engine.js";
import { createAdaptiveReferences } from "../../../physical/strategies/adaptive/references.js";
import { compileLayout, LayoutSnapshot } from "../../../physical/codecs/binary/layout-format.js";
import {
  encodeBinaryRecord,
  decodeBinaryRecord,
  binaryRecordProjection,
  type BinaryRecordReference,
} from "../../../physical/codecs/binary/record-format.js";
import type { RecordReadRepresentation } from "../../../physical/contracts/physical-codec.js";
import { adaptivePages } from "../../../physical/codecs/binary/page-format.js";
import { BPlusTreeCapacityError } from "../../../indexes/bptree/bptree-node.js";
import type { BPlusTreeNode } from "../../../indexes/bptree/bptree-node.js";
import { RecordMaterializer } from "../../../query/context/record-materializer.js";
import { QueryContext } from "../../../query/context/query-context.js";
import { emptyManifest } from "../../../commit/metadata-models.js";
import { resolveOptimizerOptions } from "../../../query/planner/optimizer-options.js";
import { ImmutableSnapshotCache } from "../../../snapshots/snapshot-reader.js";
import { ResourceScope } from "../../../resources/resource-manager.js";
import { BinaryCodec } from "../../../physical/codecs/binary/binary-codec.js";

function readReference(reference: BinaryRecordReference): RecordReadRepresentation {
  return {
    serializedSize: reference.recordBytes,
    integrity: { algorithm: "sha-256", digest: reference.recordDigest },
    representation: {
      kind: "layout-bound",
      layoutIdentity: reference.layout,
      metadataBytes: reference.metadataBytes,
      ...(reference.metadataDigest === undefined
        ? {}
        : { metadataDigest: reference.metadataDigest }),
    },
  };
}

it.for(["selective", "grouped"] as const)(
  "materializes %s fields through actual Memory ranges, cache and resource accounting",
  async (policy) => {
    const storage = new MemoryStorageDriver(),
      keys = createClassicEngine({}, new BinaryCodec());
    const layout = compileLayout(
      {
        name: "items",
        fields: {
          id: { type: "string", primary: true },
          a: { type: "boolean" },
          b: { type: "boolean" },
          n: { type: "number", nullable: true },
          text: { type: "string", nullable: true },
          zbody: { type: "string" },
        },
        indexes: [],
      },
      undefined,
      policy,
    );
    const snapshot = new LayoutSnapshot([layout]),
      record = encodeBinaryRecord(layout, {
        id: "a",
        a: true,
        b: false,
        n: 7,
        text: null,
        zbody: "x".repeat(100000),
      });
    const refs = createAdaptiveReferences(
        keys.namespace,
        new BinaryCodec().references,
        new BinaryCodec().layouts,
      ),
      ref = refs.recordKey(record.bytes, readReference(record.reference));
    await storage.put(ref, record.bytes, { condition: { type: "if-absent" } });
    const projection = binaryRecordProjection(record.reference, snapshot)!;
    if (projection.fieldDecoder.kind !== "coalesced")
      throw new Error("Binary projections must support coalesced field decoding");
    const decodeGroup = vi.spyOn(projection.fieldDecoder, "decodeFields");
    const plan = {
      maxBytes: record.bytes.length,
      projection,
      capabilities: new BinaryCodec().records.capabilities(
        readReference(record.reference).representation,
        layout,
      ),
      decoding: {
        layout,
        reference: readReference(record.reference),
        limits: { logicalDocumentBytes: 1024, persistedBytes: record.bytes.length },
      },
    };
    const context = new QueryContext(
      storage,
      { manifest: emptyManifest(), storageVersion: null },
      keys,
    );
    const materializer = new RecordMaterializer(
      resolveOptimizerOptions({
        storageProfile: {
          requestCost: 0,
          sequentialReadCost: 0,
          randomReadCost: 0,
          readByteCost: 1,
          cpuUnitCost: 0,
          effectiveReadConcurrency: 1,
          pageBytes: 4096,
          entriesPerPage: 32,
        },
      }),
      context.resources,
    );
    const full = vi.fn(async () => record.bytes);
    const initialWorkingBytes = context.resources.metrics().current.workingBytes ?? 0;
    const decode = vi.fn((bytes: Uint8Array) =>
      decodeBinaryRecord(bytes, record.reference, snapshot),
    );
    const physical = {
      ...keys,
      physical: { ...keys.physical, records: { ...keys.physical.records, decode } },
    };
    const ranges: { offset: number; length: number }[] = [],
      getRange = storage.getRange.bind(storage);
    storage.getRange = async (key, range, options) => {
      expect(range.length).toBeGreaterThan(0);
      ranges.push(range);
      return getRange(key, range, options);
    };
    try {
      // Null-only selection reads authenticated metadata once and no payload ranges.
      expect(
        await materializer.readPhysical(
          ref,
          ["text"],
          storage,
          physical,
          context,
          full,
          undefined,
          plan,
        ),
      ).toEqual({ text: null });
      expect(ranges.length).toBe(1);
      expect(full).not.toHaveBeenCalled();
      expect(decode).not.toHaveBeenCalled();
      expect(context.resources.metrics().current.workingBytes ?? 0).toBeGreaterThan(
        initialWorkingBytes,
      );
      {
        expect(
          await materializer.readPhysical(
            ref,
            ["id", "n", "text"],
            storage,
            physical,
            context,
            full,
            undefined,
            plan,
          ),
        ).toEqual({ id: "a", n: 7, text: null });
        expect(full).not.toHaveBeenCalled();
        expect(decode).not.toHaveBeenCalled();
        expect(context.metrics.directoryCacheHits).toBe(1);
        const payload = ranges.slice(1);
        expect(payload).toEqual([...payload].sort((a, b) => a.offset - b.offset));
        expect(payload).toHaveLength(1);
      }
      decodeGroup.mockClear();
      expect(
        await materializer.readPhysical(
          ref,
          ["a", "b"],
          storage,
          physical,
          context,
          full,
          undefined,
          plan,
        ),
      ).toEqual({ a: true, b: false });
      expect(decodeGroup).toHaveBeenCalledTimes(policy === "grouped" ? 1 : 2);
      expect(decodeGroup.mock.calls.flatMap((call) => call[1].map((field) => field.field))).toEqual(
        ["a", "b"],
      );
      expect(decode).not.toHaveBeenCalled();
      const validRangeRead = storage.getRange!.bind(storage);
      storage.getRange = async (key, range, options) => {
        const response = await validRangeRead(key, range, options);
        if (!response) return response;
        const corrupted = new Uint8Array(response.data);
        corrupted[0] ^= 0xff;
        return { ...response, data: corrupted };
      };
      await expect(
        materializer.readPhysical(ref, ["a"], storage, physical, context, full, undefined, plan),
      ).rejects.toThrow();
      expect(full).not.toHaveBeenCalled();
      expect(decode).not.toHaveBeenCalled();
    } finally {
      materializer.close();
      expect(context.resources.metrics().current.workingBytes ?? 0).toBe(initialWorkingBytes);
      context.close();
    }
  },
);

it("rejects foreign, corrupt and noncanonical references and compacts internal child references", () => {
  const refs = createAdaptiveReferences(
      "test",
      new BinaryCodec().references,
      new BinaryCodec().layouts,
    ),
    other = createAdaptiveReferences(
      "other",
      new BinaryCodec().references,
      new BinaryCodec().layouts,
    );
  const bytes = Uint8Array.of(1, 2, 3),
    node = refs.nodeReference(bytes);
  refs.validateNodeReference(node);
  expect(() => other.validateNodeReference(node)).toThrow("Foreign");
  expect(() => refs.validateNodeReference(node + "=")).toThrow();
  const key = refs.objectKey(bytes);
  refs.verifyObject(key, bytes);
  expect(() => refs.verifyObject(key, Uint8Array.of(2))).toThrow();
  const children = [node, refs.nodeReference(bytes)];
  const internal = {
    type: "internal" as const,
    keys: [Uint8Array.of(1)],
    children,
  } as unknown as BPlusTreeNode;
  const encoded = adaptivePages.encode(internal);
  expect(adaptivePages.decode(encoded)).toEqual(internal);
  expect(encoded.length).toBeLessThan(children.join("").length + 48);
  const layout = compileLayout({ name: "x", fields: {}, indexes: [] });
  const record = encodeBinaryRecord(layout, {}),
    ref = refs.recordKey(record.bytes, readReference(record.reference));
  expect(refs.recordReference(ref)).toEqual(readReference(record.reference));
  expect(() =>
    refs.recordKey(record.bytes, { ...readReference(record.reference), serializedSize: 1 }),
  ).toThrow();
});

it("reports APSE codec page overflow as a typed capacity condition", () => {
  const node = {
    type: "leaf" as const,
    keys: Array.from({ length: 8 }, (_, index) => Uint8Array.of(index)),
    values: Array.from({ length: 8 }, () => new Uint8Array(200_000)),
  } as unknown as BPlusTreeNode;
  expect(() => adaptivePages.measure(node)).toThrow(BPlusTreeCapacityError);
});

it("verifies compact binary page references through the shared immutable snapshot cache", async () => {
  const storage = new MemoryStorageDriver(),
    classic = createClassicEngine({ namespace: "test" }, new BinaryCodec()),
    references = createAdaptiveReferences(
      "test",
      new BinaryCodec().references,
      new BinaryCodec().layouts,
    );
  const keys = {
    ...classic,
    objectPrefix: references.objectPrefix,
    indexNodePrefix: references.indexNodePrefix,
    physical: { ...classic.physical, references },
  };
  const bytes = adaptivePages.encode({ type: "leaf", keys: [], values: [] }),
    ref = references.nodeReference(bytes);
  await storage.put(ref, bytes, { condition: { type: "if-absent" } });
  const scope = new ResourceScope({ workingBytes: 1024 * 1024 }),
    cache = new ImmutableSnapshotCache(storage, keys, scope);
  try {
    expect((await cache.storage.get(ref))?.data).toEqual(bytes);
    expect((await cache.storage.get(ref))?.data).toEqual(bytes);
  } finally {
    cache.dispose();
    expect(scope.metrics().current.workingBytes).toBe(0);
    scope.close();
  }
});
