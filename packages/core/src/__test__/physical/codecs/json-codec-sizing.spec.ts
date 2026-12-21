import { describe, expect, it } from "vitest";
import { serializeDocumentJson } from "../../../catalog/collection-schema-model.js";
import { JSONCodec } from "../../../physical/codecs/json/json-codec.js";
import { SegmentedCodec } from "../../../physical/codecs/segmented/segmented-codec.js";
import { decodeSegmentedRecord } from "../../../physical/codecs/segmented/segmented-format.js";

const maximum = Number.MAX_SAFE_INTEGER;

describe("JSON record sizing", () => {
  it("measures deeply nested valid documents without recursive stringification", () => {
    let nested: unknown = [];
    for (let depth = 0; depth < 6000; depth++) nested = { child: nested };
    const document = { id: 1, nested },
      expected = Buffer.byteLength(serializeDocumentJson(document, maximum));

    expect(new JSONCodec().records.logicalSize(document)).toBe(expected);
    expect(new SegmentedCodec().records.logicalSize(document)).toBe(expected);
    const segmented = new SegmentedCodec().records.encodeDetailed(document);
    expect(segmented.logicalSize).toBe(expected);
    let restored: unknown = decodeSegmentedRecord(segmented.persistedBytes).nested,
      restoredDepth = 0;
    while (restored && typeof restored === "object" && "child" in restored) {
      restoredDepth++;
      restored = (restored as { child: unknown }).child;
    }
    expect(restoredDepth).toBe(6000);
    expect(restored).toEqual([]);
  });

  it("counts UTF-8 multibyte and escaped JSON bytes exactly", () => {
    const document = { id: 2, text: 'café 東京 😀 "quoted" \\ line\n' },
      expected = Buffer.byteLength(serializeDocumentJson(document, maximum));
    const json = new JSONCodec().records.encodeDetailed(document),
      segmented = new SegmentedCodec().records.encodeDetailed(document);

    expect(new JSONCodec().records.logicalSize(document)).toBe(expected);
    expect(json.logicalSize).toBe(expected);
    expect(json.preparedSize).toBe(expected);
    expect(json.serializedSize).toBe(expected);
    expect(segmented.logicalSize).toBe(expected);
    expect(segmented.preparedSize).toBe(expected);
    expect(segmented.serializedSize).toBe(segmented.persistedBytes.byteLength);
    expect(segmented.serializedSize).toBeGreaterThan(segmented.logicalSize);
  });
});
