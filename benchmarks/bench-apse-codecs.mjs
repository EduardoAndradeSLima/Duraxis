// Bundled codec microbenchmark. No database or driver performance claims.
import { build } from "vite";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { performance, PerformanceObserver } from "node:perf_hooks";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const directory = resolve(".cache/apse-benchmark");
mkdirSync(directory, { recursive: true });
const bundle = await build({
  configFile: false,
  logLevel: "error",
  build: {
    write: false,
    minify: false,
    target: "node24",
    lib: { entry: "benchmarks/apse-benchmark-entry.ts", formats: ["es"] },
    rollupOptions: { external: (id) => id.startsWith("node:") },
  },
});
const entry = resolve(directory, "entry.mjs");
const outputs = Array.isArray(bundle) ? bundle.flatMap((result) => result.output) : bundle.output;
writeFileSync(entry, outputs.find((output) => output.type === "chunk" && output.isEntry).code);
const {
  compileLayout,
  LayoutSnapshot,
  layoutIdentity,
  encodeValue,
  decodeValue,
  logicalValueBytes,
  authenticate,
  digest,
  encodeBinaryRecord,
  decodeBinaryRecord,
  binaryRecordProjection,
  adaptivePages,
  encodeSegmentedRecord,
  decodeSegmentedRecord,
  encodeNode,
  decodeNode,
  validateNode,
  enableBPlusTreeProfiling,
  resetBPlusTreeProfileCounters,
  getBPlusTreeProfileCounters,
} = await import(pathToFileURL(entry).href);
const hash = (bytes) => createHash("sha256").update(bytes).digest();
const verify = (bytes, expected) => {
  if (!hash(bytes).equals(expected)) throw Error("Integrity failure");
};
const iterations = Number(process.env.APSE_BENCH_ITERATIONS ?? 1000);
if (!Number.isSafeInteger(iterations) || iterations < 100 || iterations > 100000)
  throw Error("Invalid benchmark iterations");
let sink;
const profiling = process.env.APSE_BENCH_DIAGNOSTICS === "1";
enableBPlusTreeProfiling(profiling);
let gcCount = 0,
  gcDurationMs = 0;
const gcObserver = profiling
  ? new PerformanceObserver((list) => {
      for (const event of list.getEntries()) {
        gcCount++;
        gcDurationMs += event.duration;
      }
    })
  : undefined;
gcObserver?.observe({ entryTypes: ["gc"] });
function measure(name, operation) {
  for (let i = 0; i < 100; i++) sink = operation();
  if (profiling) resetBPlusTreeProfileCounters();
  const samples = [],
    start = performance.now();
  const cpu = process.cpuUsage();
  const memoryBefore = process.memoryUsage();
  for (let i = 0; i < iterations; i++) {
    const before = performance.now();
    sink = operation();
    samples.push((performance.now() - before) * 1000);
  }
  const elapsed = performance.now() - start,
    used = process.cpuUsage(cpu),
    memoryAfter = process.memoryUsage(),
    profileCounts = profiling ? getBPlusTreeProfileCounters() : undefined;
  samples.sort((a, b) => a - b);
  return {
    name,
    iterations,
    p50Us: samples[Math.floor(iterations * 0.5)],
    p95Us: samples[Math.floor(iterations * 0.95)],
    p99Us: samples[Math.floor(iterations * 0.99)],
    operationsPerSecond: iterations / (elapsed / 1000),
    cpuUsPerOperation: (used.user + used.system) / iterations,
    ...(profiling
      ? {
          countersPerOperation: Object.fromEntries(
            Object.entries(profileCounts ?? {}).map(([key, value]) => [key, value / iterations]),
          ),
          memoryDeltaBytes: {
            heapUsed: memoryAfter.heapUsed - memoryBefore.heapUsed,
            arrayBuffers: memoryAfter.arrayBuffers - memoryBefore.arrayBuffers,
            rss: memoryAfter.rss - memoryBefore.rss,
          },
        }
      : {}),
  };
}
const schema = {
  name: "items",
  fields: {
    id: { type: "string", primary: true },
    count: { type: "number", nullable: true },
    active: { type: "boolean" },
    text: { type: "string", nullable: true },
    data: { type: "json" },
  },
  indexes: [],
};
const workloads = [
  {
    name: "ascii",
    document: {
      id: "item-0001",
      count: 15,
      active: true,
      text: "ASCII workload text ".repeat(100),
      data: { category: "a", tags: ["x", "y"] },
    },
  },
  { name: "sparse", document: { id: "item-0001", count: null, text: null } },
  {
    name: "unicode",
    document: {
      id: "é😀",
      count: -0,
      active: false,
      text: "é😀\ud800".repeat(100),
      data: [null, true, 1e30],
    },
  },
  {
    name: "wide-projection",
    document: {
      id: "a",
      count: 7,
      active: true,
      text: "x".repeat(65536),
      data: { nested: [1, 2, 3] },
    },
  },
];
const results = [];
for (const workload of workloads) {
  const json = Buffer.from(JSON.stringify(workload.document)),
    segmented = encodeSegmentedRecord(json);
  const jsonHash = hash(json),
    segmentedHash = hash(segmented);
  const codecs = [
    {
      name: "CPSE JSON",
      bytes: json.length,
      metadataBytes: 0,
      encode: () => {
        const bytes = Buffer.from(JSON.stringify(workload.document));
        return { bytes, digest: hash(bytes) };
      },
      decode: () => {
        verify(json, jsonHash);
        return JSON.parse(json.toString("utf8"));
      },
    },
    {
      name: "CPSE segmented",
      bytes: segmented.length,
      metadataBytes: new DataView(segmented.buffer, segmented.byteOffset).getUint32(8, false),
      encode: () => {
        const bytes = encodeSegmentedRecord(Buffer.from(JSON.stringify(workload.document)));
        return { bytes, digest: hash(bytes) };
      },
      decode: () => {
        verify(segmented, segmentedHash);
        return decodeSegmentedRecord(segmented);
      },
    },
  ];
  for (const policy of ["compact", "grouped", "selective"]) {
    const layout = compileLayout(schema, undefined, policy),
      snapshot = new LayoutSnapshot([layout]);
    const record = encodeBinaryRecord(layout, workload.document),
      plan = binaryRecordProjection(record.reference, snapshot);
    let projection;
    if (plan) {
      const metadata = plan.decodeMetadata({
        offset: 0,
        data: record.bytes.subarray(0, plan.range.length),
        objectSize: record.bytes.length,
        version: "benchmark",
        physicalBytesRead: plan.range.length,
      });
      const ranges = [
        ...new Map(
          metadata.fields
            .filter((field) => ["id", "count"].includes(field.field))
            .map((field) => [`${field.offset}:${field.length}`, field]),
        ).values(),
      ];
      projection = {
        requestsBeforeCoalescing: 1 + ranges.length,
        bytesBeforeCoalescing:
          plan.range.length + ranges.reduce((sum, field) => sum + field.length, 0),
      };
    }
    codecs.push({
      name: `APSE ${policy}`,
      bytes: record.bytes.length,
      metadataBytes: record.reference.metadataBytes,
      authenticationHashesPerEncode: (() => {
        const present = layout.fields.filter(
          (field) =>
            Object.hasOwn(workload.document, field.name) && workload.document[field.name] !== null,
        ).length;
        const groups = layout.groupFields ? Math.ceil(present / layout.groupFields) : 0;
        return 1 + (layout.groupFields ? 1 + groups : 0);
      })(),
      authenticationHashesPerFullDecode: (() => {
        const present = layout.fields.filter(
          (field) =>
            Object.hasOwn(workload.document, field.name) && workload.document[field.name] !== null,
        ).length;
        const groups = layout.groupFields ? Math.ceil(present / layout.groupFields) : 0;
        return 1 + (layout.groupFields ? 1 + groups : 0);
      })(),
      projection,
      encode: () => encodeBinaryRecord(layout, workload.document),
      decode: () => decodeBinaryRecord(record.bytes, record.reference, snapshot),
    });
  }
  const value = workload.document,
    encodedValue = encodeValue(value),
    compiledLayout = compileLayout(schema, undefined, "selective"),
    snapshot = new LayoutSnapshot([compiledLayout]);

  results.push({
    workload: workload.name,
    codecs: codecs.map((codec) => ({
      name: codec.name,
      bytes: codec.bytes,
      metadataBytes: codec.metadataBytes,
      ...(codec.projection ? { projection: codec.projection } : {}),
      encode: measure(`${codec.name} encode`, codec.encode),
      decode: measure(`${codec.name} decode`, codec.decode),
    })),
    phases: [
      measure("APSE nested value encode", () => encodeValue(value)),
      measure("APSE nested value decode", () => decodeValue(encodedValue)),
      measure("APSE logical byte accounting", () => logicalValueBytes(workload.document)),
      measure("APSE layout compile and fingerprint", () =>
        compileLayout(schema, undefined, "selective"),
      ),
      measure("APSE layout resolution", () => snapshot.resolve(layoutIdentity(compiledLayout))),
      measure("SHA256 digest", () => digest(json)),
      measure("SHA256 authentication", () => authenticate(json, jsonHash)),
    ],
  });
}
const node = {
  type: "leaf",
  keys: Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(8, "0")),
  values: Array.from({ length: 32 }, () => Buffer.from("index value".repeat(6)).toString("base64")),
};
const binaryNode = {
  type: "leaf",
  keys: node.keys.map((key) => Buffer.from(key, "hex")),
  values: node.values.map((value) => Buffer.from(value, "base64")),
};
const classicPage = encodeNode(node),
  binaryPage = adaptivePages.encode(binaryNode),
  classicHash = hash(classicPage),
  binaryHash = hash(binaryPage);
const pages = {
  bytes: { classic: classicPage.length, adaptive: binaryPage.length },
  measurements: [
    measure("CPSE page encode plus reference digest", () => {
      const bytes = encodeNode(node);
      return hash(bytes);
    }),
    measure("APSE page encode plus reference digest", () => {
      const bytes = adaptivePages.encode(binaryNode);
      return hash(bytes);
    }),
    measure("CPSE page verified decode", () => {
      verify(classicPage, classicHash);
      return decodeNode(classicPage);
    }),
    measure("APSE page verified decode", () => {
      verify(binaryPage, binaryHash);
      return adaptivePages.decode(binaryPage);
    }),
    measure("shared node validation", () => {
      validateNode(node);
      return true;
    }),
    measure("APSE binary node validation", () => {
      validateNode(binaryNode);
      return true;
    }),
    measure("32 hexadecimal key conversions", () =>
      node.keys.map((key) => Buffer.from(key, "hex").toString("hex")),
    ),
    measure("32 Base64 value conversions", () =>
      node.values.map((value) => Buffer.from(value, "base64").toString("base64")),
    ),
    measure("one binary-page SHA256", () => hash(binaryPage)),
  ],
};
await new Promise((resolve) => setImmediate(resolve));
gcObserver?.disconnect();
const report = {
  measuredAt: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  cpu: cpus()[0]?.model,
  sources: Object.fromEntries(
    ["binary", "values", "layout", "records", "pages", "references"].map((name) => {
      const path = `packages/core/src/physical/strategies/adaptive/${name}.ts`;
      return [path, hash(readFileSync(path)).toString("hex")];
    }),
  ),
  methodology:
    "Bundled, unminified Node ESM codecs; 100 warmup operations then timed operations. Every encode includes a trusted complete-object SHA256; every complete decode verifies that digest. Segmented/APSE projections additionally authenticate directories and segments/groups. APSE includes schema checks and exact logical-byte accounting. No I/O or database operations. Projection bytes/requests are codec plans, not measured driver traffic. CPU process usage and latency distributions are descriptive single-host measurements. APSE_BENCH_DIAGNOSTICS=1 enables per-operation instrumented counters, heap/RSS deltas and process GC observations; instrumentation is otherwise dormant.",
  profiling: {
    diagnosticsEnabled: profiling,
    countersArePerOperation: profiling,
    instrumentedBufferAndConversionCounters: profiling,
    gc: profiling ? { count: gcCount, durationMs: gcDurationMs } : undefined,
    memoryUsage: profiling ? process.memoryUsage() : undefined,
    globalGcAvailable: typeof globalThis.gc === "function",
  },
  results,
  pages,
  limitations: [
    "No database or driver I/O, maintenance or currency measurements; heap deltas and buffer counters are estimates of allocation pressure, not total V8 allocation events",
    "Whole-record integrity is equivalent; APSE and segmented codecs additionally validate their internal integrity structures",
    "Sequential execution, host load and JIT affect timings; no production defaults established",
  ],
};
if (!sink) throw Error("Missing benchmark result");
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
