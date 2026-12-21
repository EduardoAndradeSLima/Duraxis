import { describe, expect, it } from "vitest";
import {
  BinaryReader,
  BinaryWriter,
  digest,
  frame,
  unframe,
} from "../../../physical/codecs/binary/binary-format.js";
import { encodeValue, decodeValue } from "../../../physical/codecs/binary/value-format.js";
import {
  compileLayout,
  decodeLayout,
  encodeLayout,
  LayoutSnapshot,
  layoutIdentity,
} from "../../../physical/codecs/binary/layout-format.js";
import { adaptivePages } from "../../../physical/codecs/binary/page-format.js";
import type { CollectionDefinition } from "../../../catalog/collection-schema-model.js";
import type { BPlusTreeNode } from "../../../indexes/bptree/bptree-node.js";

const schema: CollectionDefinition = {
  name: "items",
  fields: {
    id: { type: "string", primary: true },
    count: { type: "number" },
    enabled: { type: "boolean" },
    data: { type: "json", nullable: true },
  },
  indexes: [],
};

describe("APSE bounded binary foundation", () => {
  it("matches independently assembled empty-page and empty-layout golden bytes", () => {
    const page = Buffer.from(
      "444250310100000032000000020000000000adca26ea0a07b867776d91065c4bbc664a791e730a7d36e0583b3b382b14c866",
      "hex",
    );
    expect(Buffer.from(adaptivePages.encode({ type: "leaf", keys: [], values: [] }))).toEqual(page);
    expect(adaptivePages.decode(page)).toEqual({ type: "leaf", keys: [], values: [] });
    const layout = Buffer.from(
      "44424d31010000003c0000000c0000000001780100000002010000004ee143e22341450fd61697bc33d858180830af7557320b22163d3eb839e3bbb5",
      "hex",
    );
    expect(
      Buffer.from(encodeLayout(compileLayout({ name: "x", fields: {}, indexes: [] }))),
    ).toEqual(layout);
    expect(decodeLayout(layout).entity).toBe("x");
    const badMagic = page.slice();
    badMagic[0] = badMagic[0]! | 128;
    badMagic.set(digest(badMagic.subarray(0, badMagic.length - 32)), badMagic.length - 32);
    expect(() => adaptivePages.decode(badMagic)).toThrow("header");
  });
  it("has stable primitive bytes and canonical safe-integer varints", () => {
    const writer = new BinaryWriter(16);
    writer.u16(0x1234);
    writer.u32(0x12345678);
    writer.f64(1);
    writer.varint(128);
    expect(Buffer.from(writer.finish()).toString("hex")).toBe("341278563412000000000000f03f8001");
    for (const value of [0, 127, 128, 16384, Number.MAX_SAFE_INTEGER]) {
      const size = value === Number.MAX_SAFE_INTEGER ? 8 : value < 128 ? 1 : value < 16384 ? 2 : 3;
      const w = new BinaryWriter(size);
      w.varint(value);
      const reader = new BinaryReader(w.finish());
      expect(reader.varint()).toBe(value);
      reader.end();
    }
    for (const data of [[128, 0], [255, 255, 255, 255, 255, 255, 255, 127], [128]])
      expect(() => new BinaryReader(Uint8Array.from(data)).varint()).toThrow();
    expect(() => new BinaryWriter(1).u32(1)).toThrow();
    expect(() => new BinaryReader(new Uint8Array()).u8()).toThrow();
  });
  it("round trips canonical binary JSON including exact UTF-16 and dangerous keys", () => {
    const inputs = [
      null,
      false,
      true,
      -0,
      Number.MIN_VALUE,
      Number.MAX_VALUE,
      "a\ud800\u0000😀é",
      [],
      {},
      { z: [null, 5, { a: true }], a: "x" },
      JSON.parse('{"__proto__":{"x":1}}'),
    ];
    for (const value of inputs) {
      const encoded = encodeValue(value);
      expect(decodeValue(encoded)).toEqual(value);
      expect(encodeValue(decodeValue(encoded))).toEqual(encoded);
      for (let i = 0; i < encoded.length; i++)
        expect(() => decodeValue(encoded.subarray(0, i))).toThrow();
    }
    expect(encodeValue({ b: 1, a: 2 })).toEqual(encodeValue({ a: 2, b: 1 }));
    expect(Buffer.from(encodeValue({ a: true })).toString("hex")).toBe("060100016102");
    const cycle: unknown[] = [];
    cycle.push(cycle);
    for (const value of [
      cycle,
      NaN,
      Infinity,
      undefined,
      new Date(),
      [, 1],
      {
        get x() {
          throw Error("getter ran");
        },
      },
    ])
      expect(() => encodeValue(value)).toThrow();
  });
  it("rejects corrupt, cross-family, unsupported and trailing frames", () => {
    const bytes = frame("DBM1", encodeValue({ a: 1 }));
    expect(unframe("DBM1", bytes)).toEqual(encodeValue({ a: 1 }));
    expect(() => unframe("DBP1", bytes)).toThrow();
    for (let i = 0; i < bytes.length; i++) {
      const bad = bytes.slice();
      bad[i] = bad[i]! ^ 1;
      expect(() => unframe("DBM1", bad)).toThrow();
    }
  });
  it("rejects malformed strings, nesting and bounded deterministic fuzz inputs", () => {
    const budget = { remaining: 4 };
    expect(decodeValue(encodeValue([1, 2]), budget)).toEqual([1, 2]);
    expect(() => decodeValue(encodeValue([3]), budget)).toThrow("limit");
    // Strict UTF-8, canonical UTF-16 selection, unknown tag, oversized array count.
    for (const input of [[4, 0, 1, 255], [4, 1, 1, 97, 0], [255], [5, 255, 255, 255, 127]])
      expect(() => decodeValue(Uint8Array.from(input))).toThrow();
    let deep: unknown = null;
    for (let i = 0; i < 66; i++) deep = [deep];
    expect(() => encodeValue(deep)).toThrow("depth");
    let seed = 27;
    for (let i = 0; i < 300; i++) {
      const data = new Uint8Array((i % 127) + 1);
      for (let j = 0; j < data.length; j++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        data[j] = seed & 255;
      }
      let value: unknown;
      try {
        value = decodeValue(data);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        continue;
      }
      expect(encodeValue(value)).toEqual(data);
    }
  });
  it("retains field IDs across reordering, removal and reintroduction", () => {
    const first = compileLayout(schema);
    const second = compileLayout(
      { ...schema, fields: { id: schema.fields!.id!, extra: { type: "string" } } },
      first,
    );
    const third = compileLayout(schema, second);
    expect(third.fields.map((f) => [f.name, f.id])).toEqual(
      first.fields.map((f) => [f.name, f.id]),
    );
    expect(second.identities.find((f) => f.name === "extra")!.id).toBeGreaterThan(
      first.identities.length,
    );
    expect(decodeLayout(encodeLayout(first))).toEqual(first);
    expect(first.fixedBytes).toBe(9);
    expect(first.variableSlots).toBe(2);
    const snapshot = new LayoutSnapshot([first, second]);
    expect(snapshot.resolve(layoutIdentity(first))).toEqual(first);
    expect(() => snapshot.resolve(layoutIdentity(third))).toThrow("absent from snapshot");
    expect(Object.isFrozen(snapshot.resolve(layoutIdentity(first)).fields[0])).toBe(true);
  });
  it("stores ordered keys and values as raw bytes in independent DBP pages", () => {
    const nodes = [
      {
        type: "leaf" as const,
        keys: [Uint8Array.of(0), Uint8Array.of(255)],
        values: [Uint8Array.of(1, 2, 3), new Uint8Array()],
      },
      { type: "internal" as const, keys: [Uint8Array.of(1)], children: ["left", "right"] },
    ] as unknown as BPlusTreeNode[];
    for (const node of nodes) {
      const bytes = adaptivePages.encode(node);
      expect(bytes.length).toBe(adaptivePages.measure(node));
      const decoded = adaptivePages.decode(bytes);
      expect(decoded).toEqual(node);
      expect(decoded.keys.every((key) => (key as unknown) instanceof Uint8Array)).toBe(true);
      if (decoded.type === "leaf")
        expect(decoded.values.every((value) => (value as unknown) instanceof Uint8Array)).toBe(
          true,
        );
      for (let i = 0; i < bytes.length; i++) {
        const bad = bytes.slice();
        bad[i] = bad[i]! ^ 1;
        expect(() => adaptivePages.decode(bad)).toThrow();
      }
    }
    expect(Buffer.from(adaptivePages.encode(nodes[0]!)).toString("hex")).toBe(
      "44425031010000003b0000000b0000000002010001ff03010203004c1da1c8dcd69d0be75cd7946dc6931373c5f1849ec3d2cb4f139d2ecab54620",
    );
    expect(() =>
      adaptivePages.encode({
        type: "leaf",
        keys: [Uint8Array.of(255), Uint8Array.of(0)],
        values: [new Uint8Array(), new Uint8Array()],
      } as unknown as BPlusTreeNode),
    ).toThrow();
  });
});
