import { describe, expect, it, vi } from "vitest";
import {
  encodeDocument,
  validateDocument,
  normalizeCollection,
} from "../../catalog/collection-schema-model.js";
import { serializeJson } from "../../resources/json-serialization.js";
import { resourceLimits, ResourceExhaustedError } from "../../resources/resource-manager.js";

describe("validated native document encoding", () => {
  it("keeps Date and undefined normalization specific to declared columns", () => {
    const schema = normalizeCollection({
      name: "items",
      fields: {
        id: { type: "number", primary: true },
        data: { type: "json" },
        date: { type: "date" },
      },
      indexes: [],
    });
    const date = new Date("2026-01-01T00:00:00.000Z");
    expect(validateDocument(schema, { date, data: undefined })).toEqual({
      date: date.toISOString(),
    });
    for (const value of [{ extra: date }, { extra: undefined }, { data: date }])
      expect(() => validateDocument(schema, value)).toThrow();
  });
  it("matches the iterative encoder for JSON escaping, ordering and numeric boundaries", () => {
    const values = [
      { text: '\u0000\b\t\n\r"\\😀\ud800', number: -0, null: null },
      { "10": 1, "2": 2, list: [1e-300, Number.MAX_VALUE, false, {}, []] },
      Object.assign(Object.create(null), { nested: { text: "x".repeat(4096) } }),
    ];
    for (const value of values) {
      const expected = serializeJson(value, 100_000, () => {
        throw new Error("limit");
      });
      const native = vi.spyOn(JSON, "stringify");
      try {
        expect(new TextDecoder().decode(encodeDocument(value))).toBe(expected);
        expect(native).toHaveBeenCalledWith(value);
      } finally {
        native.mockRestore();
      }
    }
  });

  it("falls back for deep input without imposing a second acceptance limit", () => {
    const value: Record<string, unknown> = {};
    let node = value;
    for (let i = 0; i < 3000; i++) node = node.child = {};
    const limits = resourceLimits({ maxDocumentDepth: 3001 });
    const native = vi.spyOn(JSON, "stringify");
    try {
      expect(encodeDocument(value, limits).byteLength).toBe(3000 * 10 + 2);
      expect(native.mock.calls.some(([item]) => item === value)).toBe(false);
    } finally {
      native.mockRestore();
    }
    expect(() => encodeDocument(value)).toThrow(ResourceExhaustedError);
  });

  it("enforces exact escaped UTF-8 boundaries through the bounded fallback", () => {
    const value = { text: "\u0000😀".repeat(40) };
    const size = Buffer.byteLength(JSON.stringify(value));
    expect(encodeDocument(value, resourceLimits({ maxDocumentBytes: size })).byteLength).toBe(size);
    expect(() => encodeDocument(value, resourceLimits({ maxDocumentBytes: size - 1 }))).toThrow(
      ResourceExhaustedError,
    );
  });

  it("does not retain a validation proof across mutations of caller-owned documents", () => {
    const called = vi.fn();
    const value: Record<string, unknown> = { nested: { ok: true } };
    encodeDocument(value);
    value.nested = Object.defineProperty({}, "secret", { enumerable: true, get: called });
    expect(() => encodeDocument(value)).toThrow();
    value.nested = new Proxy({}, { ownKeys: called });
    expect(() => encodeDocument(value)).toThrow();
    value.nested = { toJSON: called };
    expect(() => encodeDocument(value)).toThrow();
    expect(called).not.toHaveBeenCalled();
  });
});
