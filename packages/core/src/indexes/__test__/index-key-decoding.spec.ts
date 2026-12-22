import { describe, expect, it } from "vitest";
import {
  compareIndexScalars,
  decodeScalar,
  decodeSecondaryKey,
  encodeScalar,
  encodeSecondaryKey,
  type IndexKeyComponent,
} from "../index-key.js";
import type { IndexScalar } from "../../catalog/collection-schema-model.js";

describe("persistent index key decoding", () => {
  const values: IndexScalar[] = [
    null,
    false,
    true,
    0,
    -1,
    Number.MIN_VALUE,
    Number.MAX_VALUE,
    -Number.MAX_VALUE,
    1.25,
    "",
    "a\0b",
    "\ufefftext",
    "é😀",
    new Date(-8640000000000000),
    new Date(8640000000000000),
  ];
  it.each(["ASC", "DESC"] as const)("round trips scalars in %s order", (order) => {
    for (const value of values) {
      const decoded = decodeScalar(encodeScalar(value, order), order);
      expect(decoded).toEqual(value);
      expect(compareIndexScalars(value, decoded)).toBe(0);
    }
    expect(decodeScalar(encodeScalar(-0, order), order)).toBe(0);
  });
  it("round trips generated finite doubles and arbitrary UTF-8 strings", () => {
    let seed = 123456;
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    for (let i = 0; i < 3000; i++) {
      const bits = new DataView(new ArrayBuffer(8));
      bits.setUint32(0, next());
      bits.setUint32(4, next());
      const value = bits.getFloat64(0);
      const order = i % 2 ? "ASC" : "DESC";
      if (Number.isFinite(value))
        expect(decodeScalar(encodeScalar(value, order), order)).toBe(value);
      const string = Array.from({ length: next() % 30 }, () =>
        String.fromCodePoint(next() % 0xd800),
      ).join("");
      expect(decodeScalar(encodeScalar(string, order), order)).toBe(string);
    }
  });
  it("decodes composite mixed-direction keys and typed primary suffixes", () => {
    const fields: IndexKeyComponent[] = [
      { type: "string", order: "DESC" },
      { type: "number" },
      { type: "boolean", order: "DESC" },
      { type: "date", nullable: true },
    ];
    const input = ["a\0z", -4.5, true, null] as const;
    const orders = fields.map((field) => field.order ?? "ASC");
    expect(decodeSecondaryKey(encodeSecondaryKey(input, undefined, orders), fields).values).toEqual(
      input,
    );
    for (const [type, id] of [
      ["string", "id\0é"],
      ["number", -42],
      ["date", new Date(123)],
    ] as const) {
      expect(decodeSecondaryKey(encodeSecondaryKey(input, id, orders), fields, type)).toEqual({
        values: input,
        id,
      });
    }
  });
  it("rejects truncation at every byte of complete composite keys", () => {
    const fields: IndexKeyComponent[] = [{ type: "string", order: "DESC" }, { type: "number" }];
    const bytes = encodeSecondaryKey(["a\0b", 42], "identifier", ["DESC", "ASC"]);
    for (let end = 0; end < bytes.length; end++)
      expect(() => decodeSecondaryKey(bytes.slice(0, end), fields, "string")).toThrow();
  });
  it("rejects malformed encodings and incompatible schemas", () => {
    for (const bytes of [
      [],
      [0xff],
      [0x30, 0],
      [0x50, 0, 1],
      [0x50, 0xff, 0, 0],
      [0x10, 0],
      [0x30, 0xff, 0xf0, 0, 0, 0, 0, 0, 0],
    ])
      expect(() => decodeScalar(Uint8Array.from(bytes))).toThrow();
    expect(() => decodeSecondaryKey(encodeSecondaryKey("a"), [{ type: "number" }])).toThrow();
    expect(() => decodeSecondaryKey(encodeSecondaryKey(null), [{ type: "string" }])).toThrow();
    expect(() => decodeSecondaryKey(encodeSecondaryKey("a", 1), [{ type: "string" }])).toThrow();
    expect(() =>
      decodeSecondaryKey(encodeSecondaryKey("a", 1), [{ type: "string" }], "date"),
    ).toThrow();
  });
});
