import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

const enginePaths = [
  "../../../physical/strategies/classic/classic-engine.ts",
  "../../../physical/strategies/classic/records/record-storage.ts",
  "../../../physical/strategies/classic/indexes/index-storage.ts",
  "../../../physical/strategies/classic/references/reference-storage.ts",
  "../../../physical/strategies/classic/metadata/metadata-storage.ts",
  "../../../physical/strategies/adaptive/adaptive-engine.ts",
  "../../../physical/strategies/adaptive/record-storage.ts",
  "../../../physical/strategies/adaptive/indexes.ts",
  "../../../physical/strategies/adaptive/adaptive-indexes.ts",
  "../../../physical/strategies/adaptive/references.ts",
  "../../../physical/strategies/adaptive/metadata.ts",
] as const;

it("keeps physical engine paths behind codec contracts without concrete codec branches", async () => {
  for (const path of enginePaths) {
    const source = await readFile(new URL(path, import.meta.url), "utf8");
    expect(source, path).not.toMatch(/from\s+["'][^"']*physical\/codecs\//);
    expect(source, path).not.toMatch(/\b(?:JSONCodec|SegmentedCodec|BinaryCodec)\b/);
    expect(source, path).not.toMatch(/codec\.(?:id|formatIdentity)\s*===\s*["'][^"']+["']/);
  }

  const classic = await readFile(new URL(enginePaths[0], import.meta.url), "utf8"),
    adaptive = await readFile(new URL(enginePaths[5], import.meta.url), "utf8"),
    references = await readFile(new URL(enginePaths[3], import.meta.url), "utf8");
  expect(classic).toContain("createClassicRecords(references, codec, layouts)");
  expect(classic).toContain("createClassicIndexes(codec.pages)");
  expect(classic).toContain("createClassicMetadata(references, codec.metadata");
  expect(adaptive).toContain("codec.metadata");
  expect(adaptive).toContain("createAdaptiveIndexes");
  expect(references).toContain("codec: ReferenceCodec");
  expect(references).not.toMatch(/codec\?\.(?:encode|decode)/);
});
