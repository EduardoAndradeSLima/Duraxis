import { describe, expect, it } from "vitest";
import { PrimaryKeyCodec } from "../../generation/primary-key.js";
import {
  generateDocumentValues,
  uuidV7,
  validateGenerationRule,
} from "../../generation/generated-value.js";
const now = new Date("2026-01-01T00:00:00.000Z");
const sequence = async () => 1;
describe("typed primary key codec", () => {
  it("roundtrips numeric bounds and preserves numeric ordering", () => {
    const values = [
      Number.MIN_SAFE_INTEGER,
      -100,
      -1,
      0,
      1,
      2,
      3,
      10,
      20,
      100,
      Number.MAX_SAFE_INTEGER,
    ];
    const encoded = values.map((value) => PrimaryKeyCodec.encode("number", value));
    expect([...encoded].sort()).toEqual(encoded);
    expect(encoded.map((value) => PrimaryKeyCodec.decode("number", value))).toEqual(values);
    expect(() => PrimaryKeyCodec.encode("number", 1.5)).toThrow("safe integer");
  });
  it("separates types and preserves dates and UTF-8 string ordering", () => {
    expect(
      new Set([
        PrimaryKeyCodec.encode("string", "1"),
        PrimaryKeyCodec.encode("number", 1),
        PrimaryKeyCodec.encode("date", new Date(1)),
      ]).size,
    ).toBe(3);
    for (const value of [new Date(-8640000000000000), now, new Date(8640000000000000)])
      expect(PrimaryKeyCodec.decode("date", PrimaryKeyCodec.encode("date", value))).toEqual(value);
    expect(PrimaryKeyCodec.compare("date", new Date(-1), now)).toBe(-1);
    expect(PrimaryKeyCodec.decode("string", PrimaryKeyCodec.encode("string", "São Paulo"))).toBe(
      "São Paulo",
    );
    expect(() => PrimaryKeyCodec.decode("string", "sff")).toThrow("Noncanonical");
    expect(() => PrimaryKeyCodec.encode("date", new Date(NaN))).toThrow("valid Date");
  });
});
describe("declarative generation", () => {
  it("preserves explicit falsy and null values and normalizes defaults", async () => {
    const rules = {
      count: { type: "number", default: 5 },
      active: { type: "boolean", default: true },
      label: { type: "string", default: "x" },
      description: { type: "string", nullable: true, default: null },
      created: { type: "date", default: { kind: "now" } },
    } as const;
    const result = await generateDocumentValues(
      rules,
      { count: 0, active: false, label: "", description: null },
      { operation: "insert", now, sequence },
    );
    expect(result).toEqual({
      count: 0,
      active: false,
      label: "",
      description: null,
      created: now.toISOString(),
    });
    expect(
      (
        await generateDocumentValues(
          rules,
          { count: undefined },
          { operation: "insert", now, sequence },
        )
      ).count,
    ).toBe(5);
  });
  it("shares one operation timestamp, preserves immutable values and skips no-op timestamps", async () => {
    const rules = {
      name: { type: "string", required: true },
      created: { type: "date", immutable: true, default: { kind: "now" } },
      updated: { type: "date", default: { kind: "now" }, onUpdate: { kind: "now" } },
    } as const;
    const input = { name: "Ada" };
    const original = await generateDocumentValues(rules, input, {
      operation: "insert",
      now,
      sequence,
    });
    expect(input).toEqual({ name: "Ada" });
    expect(original.created).toBe(original.updated);
    const later = new Date(now.getTime() + 1000);
    expect(
      await generateDocumentValues(
        rules,
        { name: undefined, updated: later },
        { operation: "update", now: later, sequence },
        original,
      ),
    ).toEqual(original);
    const updated = await generateDocumentValues(
      rules,
      { name: "Grace", updated: now },
      { operation: "update", now: later, sequence },
      original,
    );
    expect(updated.updated).toBe(later.toISOString());
    expect(updated.created).toBe(original.created);
    await expect(
      generateDocumentValues(
        rules,
        { created: later },
        { operation: "update", now: later, sequence },
        original,
      ),
    ).rejects.toThrow("Immutable");
  });
  it("encodes UUID v7 timestamps, version and variant bits", async () => {
    const id = uuidV7(now);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(parseInt(id.replaceAll("-", "").slice(0, 12), 16)).toBe(now.getTime());
    const rules = { id: { type: "string", generated: "uuid" } } as const;
    const result = await generateDocumentValues(rules, {}, { operation: "insert", now, sequence });
    expect(result.id).toMatch(/^[0-9a-f-]{14}4[0-9a-f-]+$/);
    await expect(
      generateDocumentValues(rules, { id: "invalid" }, { operation: "insert", now, sequence }),
    ).rejects.toThrow("UUID");
  });
  it("delegates all sequence allocations to its transaction context", async () => {
    const allocations: unknown[] = [];
    const allocate = async (name: string, explicit?: number) => {
      allocations.push([name, explicit]);
      return explicit ?? 42;
    };
    const rules = {
      id: { type: "number", generated: "increment", primary: true },
      ticket: { type: "number", generated: "increment" },
    } as const;
    expect(
      await generateDocumentValues(
        rules,
        { ticket: 100 },
        { operation: "insert", now, sequence: allocate },
      ),
    ).toEqual({ id: 42, ticket: 100 });
    expect(allocations).toEqual([
      ["id", undefined],
      ["ticket", 100],
    ]);
  });
  it("rejects invalid defaults and incompatible expressions without evaluating functions", () => {
    for (const rule of [
      { type: "number", default: "wrong" },
      { type: "string", default: null },
      { type: "number", generated: "uuid" },
      { type: "date", primary: true, onUpdate: { kind: "now" } },
      { type: "date", immutable: true, onUpdate: { kind: "now" } },
      {
        type: "string",
        default: () => {
          throw Error("must not execute");
        },
      },
    ])
      expect(() => validateGenerationRule(rule as never)).toThrow();
  });
});
