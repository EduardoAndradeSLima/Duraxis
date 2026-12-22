import { describe, expect, it, vi } from "vitest";
import {
  encodeBinaryRecord,
  decodeBinaryRecord,
  binaryRecordProjection,
} from "../../../physical/codecs/binary/record-format.js";
import {
  compileLayout,
  decodeLayout,
  encodeLayout,
  LayoutSnapshot,
} from "../../../physical/codecs/binary/layout-format.js";
import { logicalValueBytes } from "../../../physical/codecs/binary/value-format.js";
import { createAdaptiveIndexStrategy } from "../../../physical/strategies/adaptive/indexes.js";
import { BinaryCodec } from "../../../physical/codecs/binary/binary-codec.js";
import { digest } from "../../../physical/codecs/binary/binary-format.js";
import { BPlusTree } from "../../../indexes/bptree/bptree.js";
import { BPlusTreeValidator } from "../../../indexes/bptree/bptree-validator.js";
import type { BPlusTreeNode } from "../../../indexes/bptree/bptree-node.js";
import type { CollectionDefinition } from "../../../catalog/collection-schema-model.js";

const schema: CollectionDefinition = {
  name: "items",
  fields: {
    id: { type: "string", primary: true },
    n: { type: "number", nullable: true },
    b: { type: "boolean" },
    text: { type: "string", nullable: true },
    data: { type: "json" },
    date: { type: "date" },
  },
  indexes: [],
};

describe("APSE DBF records", () => {
  it("compiles immutable execution layouts with canonical DBM bytes", () => {
    const layout = compileLayout(schema),
      persisted = encodeLayout(layout),
      loaded = decodeLayout(persisted);

    expect(Object.isFrozen(layout)).toBe(true);
    expect(Object.isFrozen(layout.fields)).toBe(true);
    expect(Object.isFrozen(layout.fields[0])).toBe(true);
    expect(encodeLayout(loaded)).toEqual(persisted);
    expect(loaded).toEqual(layout);
  });
  it("matches an independently assembled empty-record golden fixture", () => {
    const layout = compileLayout({ name: "x", fields: {}, indexes: [] });
    const record = encodeBinaryRecord(layout, {});
    // Assemble header independently; its layout digest is anchored by the DBM fixture.
    const golden = Buffer.alloc(52);
    golden.write("DBF1");
    golden.writeUInt16LE(1, 4);
    golden.writeUInt32LE(52, 8);
    golden.writeUInt32LE(52, 12);
    Buffer.from(record.reference.layout, "hex").copy(golden, 16);
    golden.writeUInt32LE(2, 48);
    expect(Buffer.from(record.bytes)).toEqual(golden);
    expect(decodeBinaryRecord(golden, record.reference, new LayoutSnapshot([layout]))).toEqual({});
  });
  it("rejects structurally invalid records even with recomputed trusted hashes", () => {
    const layout = compileLayout(schema),
      snapshot = new LayoutSnapshot([layout]);
    const record = encodeBinaryRecord(layout, { id: "x", n: 7 });
    const corruptions = [
      (data: Uint8Array) => {
        data[52] = data[52]! | 3;
      },
      (data: Uint8Array) => {
        data[54] = 127;
      },
      (data: Uint8Array) => {
        new DataView(data.buffer).setUint32(48, 2, true);
      },
    ];
    for (const corrupt of corruptions) {
      const bytes = record.bytes.slice();
      corrupt(bytes);
      const reference = {
        ...record.reference,
        metadataDigest: Buffer.from(
          digest(bytes.subarray(0, record.reference.metadataBytes)),
        ).toString("hex"),
        recordDigest: Buffer.from(digest(bytes)).toString("hex"),
      };
      expect(() => decodeBinaryRecord(bytes, reference, snapshot)).toThrow();
    }
  });
  it("round trips fixed, variable, missing, null and Unicode without JSON serialization", () => {
    const layout = compileLayout(schema),
      snapshot = new LayoutSnapshot([layout]);
    const values = [
      {
        id: "a",
        n: 1,
        b: false,
        text: "😀\ud800",
        data: { nested: [null, true, 1e-23] },
        date: "2026-12-16T00:00:00.000Z",
      },
      { id: "b", n: null, text: null },
      { id: "c" },
    ];
    const stringify = vi.spyOn(JSON, "stringify").mockImplementation(() => {
      throw Error("JSON staging");
    });
    try {
      for (const value of values) {
        const record = encodeBinaryRecord(layout, value);
        expect(decodeBinaryRecord(record.bytes, record.reference, snapshot)).toEqual(value);
        expect(encodeBinaryRecord(layout, value)).toEqual(record);
      }
    } finally {
      stringify.mockRestore();
    }
  });
  it("accounts for JSON logical bytes without creating JSON text", () => {
    for (const value of [
      null,
      -0,
      1e23,
      {},
      [],
      { a: '😀\ud800\udfff\u0001\t"\\', b: [1, true, false, null] },
    ])
      expect(logicalValueBytes(value)).toBe(Buffer.byteLength(JSON.stringify(value)));
    let seed = 91;
    for (let i = 0; i < 200; i++) {
      let value = "";
      for (let j = 0; j < 80; j++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        value += String.fromCharCode(seed & 65535);
      }
      expect(logicalValueBytes(value)).toBe(Buffer.byteLength(JSON.stringify(value)));
    }
  });
  it("authenticates selected ranges independently and enforces storage version consistency", () => {
    const layout = compileLayout(schema),
      snapshot = new LayoutSnapshot([layout]);
    const record = encodeBinaryRecord(layout, {
      id: "a",
      n: 7,
      text: null,
      data: "x".repeat(20000),
    });
    const plan = binaryRecordProjection(record.reference, snapshot)!;
    const metadata = plan.decodeMetadata({
      data: record.bytes.subarray(0, plan.range.length),
      offset: 0,
      objectSize: record.bytes.length,
      version: "v1",
      physicalBytesRead: plan.range.length,
    });
    let readBytes = plan.range.length;
    expect(metadata.inlineFields).toEqual([{ field: "text", value: null }]);
    expect(metadata.missingFields).toContain("b");
    for (const name of ["id", "n"]) {
      const range = metadata.fields.find((f) => f.field === name)!;
      const data = record.bytes.subarray(range.offset, range.offset + range.length);
      readBytes += data.length;
      expect(plan.fieldDecoder.decodeField(data, range)).toEqual(
        name === "id" ? "a" : name === "n" ? 7 : null,
      );
      expect(() =>
        plan.validateFieldResponse(
          {
            data,
            offset: range.offset,
            objectSize: record.bytes.length,
            version: "v2",
            physicalBytesRead: data.length,
          },
          range,
          "v1",
        ),
      ).toThrow();
      if (data.length) {
        const corrupt = data.slice();
        corrupt[0] = corrupt[0]! ^ 1;
        expect(() => plan.fieldDecoder.decodeField(corrupt, range)).toThrow();
      }
    }
    expect(readBytes).toBeLessThan(record.bytes.length / 10);
    expect(metadata.fields.find((f) => f.field === "b")).toBeUndefined();
    const bad = record.bytes.slice();
    bad[16] = bad[16]! ^ 1;
    expect(() =>
      plan.decodeMetadata({
        data: bad.subarray(0, plan.range.length),
        offset: 0,
        objectSize: bad.length,
        version: "v1",
        physicalBytesRead: plan.range.length,
      }),
    ).toThrow();
    expect(() => decodeBinaryRecord(bad, record.reference, snapshot)).toThrow();
  });
  it("resolves historical layouts and preserves additional fields", () => {
    const first = compileLayout({ ...schema, allowAdditionalFields: true }),
      second = compileLayout(
        { ...schema, fields: { ...schema.fields, newField: { type: "boolean" } } },
        first,
      );
    const record = encodeBinaryRecord(first, { id: "x", extra: { nested: [2, 3] } });
    expect(
      decodeBinaryRecord(record.bytes, record.reference, new LayoutSnapshot([first, second])),
    ).toEqual({ id: "x", extra: { nested: [2, 3] } });
    expect(() =>
      decodeBinaryRecord(record.bytes, record.reference, new LayoutSnapshot([second])),
    ).toThrow();
    expect(binaryRecordProjection(record.reference, new LayoutSnapshot([first]))).toBeUndefined();
    expect(() => encodeBinaryRecord(second, { id: "x", extra: 1 })).toThrow();
    expect(() => encodeBinaryRecord(second, { id: "x", b: null })).toThrow();
    expect(() => encodeBinaryRecord(second, { id: "x", n: "1" })).toThrow();
  });
});

it.for(["compact", "grouped", "selective"] as const)(
  "persists and authenticates the %s policy",
  (policy) => {
    const layout = compileLayout(schema, undefined, policy),
      snapshot = new LayoutSnapshot([layout]);
    const input = { id: "a", n: 7, b: true, data: [1, 2], text: null };
    const record = encodeBinaryRecord(layout, input);
    expect(snapshot.resolve(record.reference.layout).recordPolicy).toBe(policy);
    expect(decodeBinaryRecord(record.bytes, record.reference, snapshot)).toEqual(input);
    const plan = binaryRecordProjection(record.reference, snapshot);
    if (policy === "compact") {
      expect(plan).toBeUndefined();
      expect(record.reference.metadataDigest).toBeUndefined();
      return;
    }
    const metadata = plan!.decodeMetadata({
      offset: 0,
      data: record.bytes.subarray(0, record.reference.metadataBytes),
      objectSize: record.bytes.length,
      version: "v",
      physicalBytesRead: record.reference.metadataBytes,
    });
    for (const range of metadata.fields) {
      expect(range.length).toBeGreaterThan(0);
      expect(range.digest).toMatch(/^[a-f0-9]{64}$/);
      expect(
        plan!.fieldDecoder.decodeField(
          record.bytes.subarray(range.offset, range.offset + range.length),
          range,
        ),
      ).toEqual(input[range.field as keyof typeof input]);
    }
    const bad = record.bytes.slice();
    bad[bad.length - 1] = bad[bad.length - 1]! ^ 1;
    expect(() => decodeBinaryRecord(bad, record.reference, snapshot)).toThrow();
  },
);

it("uses shared B+Tree algorithms with binary byte capacity, retaining historical roots", async () => {
  const indexes = createAdaptiveIndexStrategy(
    { maxKeys: 4096, maxNodeBytes: 512 },
    new BinaryCodec().pages,
  );
  const pages = new Map<string, Uint8Array>();
  const io = {
    async read(ref: string) {
      const bytes = pages.get(ref);
      if (!bytes) throw Error("missing page");
      return indexes.pages.decode(bytes);
    },
    async write(node: BPlusTreeNode) {
      const ref = `p${pages.size}`;
      pages.set(ref, indexes.pages.encode(node));
      return ref;
    },
  };
  const tree = new BPlusTree(io, undefined, indexes);
  let root: string | null = null;
  for (let i = 0; i < 160; i++)
    root = await tree.put(root, Uint8Array.of(i), new Uint8Array(25).fill(i));
  const historical = root;
  const validation = await new BPlusTreeValidator(io, undefined, undefined, indexes).validate(root);
  expect(validation.valid).toBe(true);
  expect(validation.height).toBeGreaterThan(1);
  for (let i = 0; i < 160; i += 2) root = await tree.delete(root, Uint8Array.of(i));
  expect(
    (await new BPlusTreeValidator(io, undefined, undefined, indexes).validate(root)).valid,
  ).toBe(true);
  for (let i = 0; i < 160; i++) {
    expect(await tree.get(root, Uint8Array.of(i))).toEqual(
      i % 2 ? new Uint8Array(25).fill(i) : null,
    );
    expect(await tree.get(historical, Uint8Array.of(i))).toEqual(new Uint8Array(25).fill(i));
  }
  const ascending: number[] = [],
    descending: number[] = [];
  for await (const entry of tree.scan(root)) ascending.push(entry.key[0]!);
  for await (const entry of tree.scan(root, { direction: "DESC" })) descending.push(entry.key[0]!);
  expect(descending).toEqual([...ascending].reverse());
  expect(() => indexes.resolvePagePolicy({ maxKeys: 32 })).toThrow();
});

it("owns mutable Buffer keys and values before staging binary APSE pages", async () => {
  const indexes = createAdaptiveIndexStrategy(
    { maxKeys: 32, maxNodeBytes: 4096 },
    new BinaryCodec().pages,
  );
  const pages = new Map<string, Uint8Array>();
  const io = {
    async read(ref: string) {
      const bytes = pages.get(ref);
      if (!bytes) throw Error("missing page");
      return indexes.pages.decode(bytes);
    },
    async write(node: BPlusTreeNode) {
      const ref = `p${pages.size}`;
      pages.set(ref, indexes.pages.encode(node));
      return ref;
    },
  };
  const tree = new BPlusTree(io, undefined, indexes),
    key = Buffer.from([1]),
    value = Buffer.from([2, 3]);
  const root = await tree.put(null, key, value);

  key.fill(9);
  value.fill(8);

  expect(await tree.get(root, Uint8Array.of(1))).toEqual(Uint8Array.of(2, 3));
  expect(await tree.get(root, Uint8Array.of(9))).toBeNull();
});
