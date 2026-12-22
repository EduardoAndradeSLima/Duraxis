// Summarize a real V8 CPU sampling profile; inclusive samples are estimates, not timers.
import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

const path = process.argv[2];
if (!path)
  throw Error("Usage: node benchmarks/summarize-apse-profile.mjs input.cpuprofile [output.json]");
const bytes = await readFile(path),
  profile = JSON.parse(bytes);
const output = resolve(process.argv[3] ?? "docs/architecture/apse/runtime-profile.json"),
  compressedProfile = output.replace(/\.json$/, "") + ".cpuprofile.gz",
  compressed = gzipSync(bytes, { level: 9 });
if (
  !Array.isArray(profile.nodes) ||
  !Array.isArray(profile.samples) ||
  !Array.isArray(profile.timeDeltas) ||
  profile.samples.length !== profile.timeDeltas.length
)
  throw Error("Invalid V8 CPU sampling profile");
const nodes = new Map(profile.nodes.map((node) => [node.id, node])),
  parents = new Map();
for (const node of profile.nodes)
  for (const child of node.children ?? []) parents.set(child, node.id);
const phases = Object.fromEntries(
  [
    "binaryRecordEncode",
    "binaryRecordDecode",
    "binaryValueEncode",
    "binaryValueDecode",
    "projectionMetadata",
    "projectionField",
    "layoutCompile",
    "layoutResolution",
    "logicalByteAccounting",
    "authentication",
    "sha256Digest",
    "pageValidation",
    "pageMeasurement",
    "pageEncoding",
    "pageDecoding",
    "treeLookup",
    "treeBatch",
  ].map((name) => [name, { inclusiveSamples: 0, inclusiveSampledUsEstimate: 0 }]),
);
const names = {
  encodeBinaryRecord: "binaryRecordEncode",
  decodeBinaryRecord: "binaryRecordDecode",
  encodeValue: "binaryValueEncode",
  decodeValue: "binaryValueDecode",
  decodeMetadata: "projectionMetadata",
  decodeField: "projectionField",
  compileLayout: "layoutCompile",
  layoutIdentity: "layoutResolution",
  logicalValueBytes: "logicalByteAccounting",
  authenticate: "authentication",
  digest: "sha256Digest",
  validateNode: "pageValidation",
  payloadSize: "pageMeasurement",
  measure: "pageMeasurement",
  encode: "pageEncoding",
  decode: "pageDecoding",
  search: "treeLookup",
  batch: "treeBatch",
};
const self = new Map();
for (let index = 0; index < profile.samples.length; index++) {
  const delta = profile.timeDeltas[index];
  if (!Number.isFinite(delta) || delta < -10) throw Error("Invalid sampling duration");
  const sampledUs = Math.max(0, delta);
  let id = profile.samples[index];
  const seen = new Set(),
    included = new Set();
  const leaf = nodes.get(id)?.callFrame;
  if (leaf?.url?.includes("/packages/core/dist/")) {
    const key = `${leaf.functionName}:${leaf.lineNumber}`,
      value = self.get(key) ?? {
        function: leaf.functionName,
        line: leaf.lineNumber + 1,
        selfSamples: 0,
        selfSampledUsEstimate: 0,
      };
    value.selfSamples++;
    value.selfSampledUsEstimate += sampledUs;
    self.set(key, value);
  }
  while (id !== undefined && !seen.has(id)) {
    seen.add(id);
    const frame = nodes.get(id)?.callFrame;
    if (frame?.url?.includes("/packages/core/dist/") && Object.hasOwn(names, frame.functionName))
      included.add(names[frame.functionName]);
    id = parents.get(id);
  }
  for (const phase of included) {
    phases[phase].inclusiveSamples++;
    phases[phase].inclusiveSampledUsEstimate += sampledUs;
  }
}
const report = {
  runtime: process.version,
  sourceProfile: basename(path),
  compressedProfile: basename(compressedProfile),
  compressedProfileSha256: createHash("sha256").update(compressed).digest("hex"),
  profileSha256: createHash("sha256").update(bytes).digest("hex"),
  coreBuildSha256: createHash("sha256")
    .update(await readFile("packages/core/dist/index.js"))
    .digest("hex"),
  samples: profile.samples.length,
  durationUs: profile.endTime - profile.startTime,
  methodology:
    "Actual V8 CPU sampling across integrated Memory benchmark modes. Inclusive phases overlap; sampling durations estimate time associated with sampled stacks and are not independent encode/decode CPU timers. Setup/loading is included in the original profile. Hot functions are Core self samples only. Tiny negative V8 sample deltas from runtime clock jitter (>-10 microseconds) contribute zero.",
  phases,
  hotCoreFunctions: [...self.values()].sort((a, b) => b.selfSamples - a.selfSamples).slice(0, 30),
};
await writeFile(compressedProfile, compressed);
await writeFile(output, JSON.stringify(report, null, 2) + "\n");
process.stdout.write(JSON.stringify({ samples: report.samples, phases }, null, 2) + "\n");
