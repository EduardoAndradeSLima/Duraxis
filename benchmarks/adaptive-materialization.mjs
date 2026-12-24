import { performance } from "node:perf_hooks";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir, cpus, platform } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { DuraxisDatabase, STORAGE_COST_PROFILES } from "../packages/core/dist/index.js";
import { MemoryStorageDriver } from "../packages/storage-memory/dist/index.js";

const repeats = Number(process.env.BENCH_REPEATS ?? 40);
const warmup = Number(process.env.BENCH_WARMUP ?? 12);
const initialWarmup = Number(process.env.BENCH_INITIAL_WARMUP ?? 1000);
const sizes = (process.env.BENCH_SIZES ?? "1024,10240,102400,1048576,2097152")
  .split(",")
  .map(Number);
const ratios = [0.001, 0.01, 0.05, 0.1, 0.25, 0.5, 0.9, 1];
const driver = process.env.BENCH_DRIVER ?? "memory";
const latencyMs = Number(process.env.BENCH_LATENCY_MS ?? 0);
const bandwidth = Number(process.env.BENCH_BYTES_PER_MS ?? 0);
const requestPriceUsd =
  process.env.BENCH_REQUEST_PRICE_USD === undefined
    ? undefined
    : Number(process.env.BENCH_REQUEST_PRICE_USD);
const transferPricePerGbUsd =
  process.env.BENCH_TRANSFER_PRICE_PER_GB_USD === undefined
    ? undefined
    : Number(process.env.BENCH_TRANSFER_PRICE_PER_GB_USD);
if (![repeats, warmup, ...sizes].every((n) => Number.isSafeInteger(n) && n > 0))
  throw new Error("Invalid benchmark dimensions");
const percentile = (a, p) => [...a].sort((x, y) => x - y)[Math.ceil(a.length * p) - 1];
const summary = (a) => ({
  p50: percentile(a, 0.5),
  p95: percentile(a, 0.95),
  p99: percentile(a, 0.99),
});
let storage, directory, restore;
let transportRequests = 0,
  transportBytes = 0;
if (driver === "memory") storage = new MemoryStorageDriver();
else if (driver === "disk") {
  const { AsyncDiskStorageDriver } = await import("../packages/storage-disk/dist/index.js");
  directory = await mkdtemp(join(tmpdir(), "duraxis-adaptive-"));
  storage = await AsyncDiskStorageDriver.open({ directory });
} else if (driver === "s3-fixture") {
  const { FakeS3Transport } =
    await import("../packages/storage-s3/src/__test__/driver/fake-s3.transport.ts");
  const require = createRequire(new URL("../packages/storage-s3/package.json", import.meta.url));
  const { S3Client, GetObjectCommand } = require("@aws-sdk/client-s3");
  const { S3StorageDriver } = await import("../packages/storage-s3/dist/index.js");
  const fixture = new FakeS3Transport();
  fixture.before = async (command) => {
    if (!(command instanceof GetObjectCommand)) return;
    transportRequests++;
    const range = command.input.Range && /^bytes=(\d+)-(\d+)$/.exec(command.input.Range);
    const bytes = range
      ? Number(range[2]) - Number(range[1]) + 1
      : (fixture.entries.get(`${command.input.Bucket}/${command.input.Key}`)?.body.byteLength ?? 0);
    transportBytes += bytes;
    const delay = latencyMs + (bandwidth ? bytes / bandwidth : 0);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
  };
  const previous = S3Client.prototype.send;
  S3Client.prototype.send = (command) => fixture.send(command);
  restore = () => {
    S3Client.prototype.send = previous;
  };
  storage = new S3StorageDriver({
    bucket: "duraxis-tests",
    client: { region: "us-east-1", credentials: { accessKeyId: "test", secretAccessKey: "test" } },
  });
} else throw new Error("Choose memory, disk, or s3-fixture; no live provider mode");
const profile = driver === "s3-fixture" ? "s3" : driver;
const resolvedProfile = {
  ...STORAGE_COST_PROFILES[profile],
  ...(process.env.BENCH_PROFILE_JSON ? JSON.parse(process.env.BENCH_PROFILE_JSON) : {}),
  ...(requestPriceUsd !== undefined || transferPricePerGbUsd !== undefined
    ? { requestPriceUsd, transferPricePerGbUsd, monetaryUnitUsd: 0.000001 }
    : {}),
};
const results = [],
  writes = [];
const resources = {
  maxDocumentBytes: Math.max(...sizes) + 65536,
  maxStorageReadBytes: Math.max(...sizes) + 262144,
  maxQueryWorkingBytes: 128 * 1024 * 1024,
  maxTransactionWorkingBytes: 256 * 1024 * 1024,
};
function database(mode, namespace, writeSegmented = false) {
  return new DuraxisDatabase({
    storage,
    namespace,
    recordFormat: writeSegmented ? "segmented" : undefined,
    resources,
    optimizer: {
      strategy: "cost-based",
      objective: requestPriceUsd === undefined ? "balanced" : "monetary-cost",
      statistics: { autoAnalyze: false, persist: false },
      storageProfile:
        mode === "selective-control"
          ? {
              ...resolvedProfile,
              requestCost: 0,
              randomReadCost: 0,
              ...(requestPriceUsd !== undefined ? { requestPriceUsd: 0 } : {}),
            }
          : resolvedProfile,
      materialization: { strategy: mode === "full-document" ? "full-document" : "adaptive" },
    },
  });
}
try {
  for (const size of sizes) {
    const namespace = `adaptive-${size}`;
    let db = database("adaptive", namespace, true);
    await db.defineCollection({
      name: "items",
      fields: {
        id: { type: "number", primary: true },
        a: { type: "string", required: true },
        b: { type: "string" },
        m: { type: "json", required: true },
        z: { type: "string" },
      },
      indexes: [],
    });
    const before = storage.getMetrics(),
      started = performance.now();
    for (let i = 0; i < ratios.length; i++)
      for (const fragmented of [false, true]) {
        const length = Math.max(1, Math.floor((size * ratios[i]) / 2));
        await db.transaction((tx) =>
          tx.insertDocument("items", {
            id: i * 2 + Number(fragmented),
            a: "a".repeat(length),
            ...(fragmented ? { z: "z".repeat(length) } : { b: "b".repeat(length) }),
            m: { data: "m".repeat(Math.max(0, size - 2 * length)) },
          }),
        );
      }
    const after = storage.getMetrics();
    writes.push({
      size,
      elapsedMs: performance.now() - started,
      requests: after.writes - before.writes,
      physicalPayloadBytesWritten: after.bytesWritten - before.bytesWritten,
    });
    await db.close();
    // Rotate policy order by size to reduce consistent warm-machine order bias.
    const modes =
      sizes.indexOf(size) % 2
        ? ["full-document", "adaptive", "selective-control"]
        : ["adaptive", "selective-control", "full-document"];
    for (const mode of modes) {
      db = database(mode, namespace);
      try {
        for (let i = 0; i < ratios.length; i++)
          for (const fragmented of [false, true]) {
            const query = {
              collection: "items",
              where: {
                type: "comparison",
                field: "$id",
                operator: "eq",
                value: i * 2 + Number(fragmented),
              },
              projection: ["a", fragmented ? "z" : "b"],
            };
            const samples = [],
              planning = [],
              physical = [],
              requests = [],
              projected = [],
              full = [],
              fallbacks = [],
              physicalRequests = [],
              rangeRequests = [],
              directoryHits = [],
              gaps = [];
            let cold;
            const run = async () => {
              let metrics;
              const t = performance.now();
              await db.queryAll(query, {
                onMetrics: (value) => {
                  metrics = value;
                },
              });
              return { elapsedMs: performance.now() - t, metrics };
            };
            cold = await run();
            if (size === sizes[0] && i === 0 && !fragmented)
              for (let j = 0; j < initialWarmup; j++) await run();
            for (let j = 0; j < warmup; j++) await run();
            globalThis.gc?.();
            const cpu = process.cpuUsage(),
              heap = process.memoryUsage();
            const startRequests = transportRequests,
              startBytes = transportBytes;
            for (let j = 0; j < repeats; j++) {
              const { elapsedMs, metrics } = await run();
              samples.push(elapsedMs);
              planning.push(metrics.planningDurationMs);
              physical.push(metrics.physicalBytesRead);
              requests.push(metrics.storageReads);
              projected.push(metrics.projectedDocumentReads);
              full.push(metrics.fullDocumentReads);
              directoryHits.push(metrics.directoryCacheHits);
              fallbacks.push(metrics.materializationFallbacks ?? 0);
              physicalRequests.push(metrics.physicalStorageRequests ?? metrics.storageReads);
              rangeRequests.push(metrics.rangeRequests ?? 0);
              gaps.push(metrics.coalescedBytes);
            }
            const cpuDelta = process.cpuUsage(cpu),
              endHeap = process.memoryUsage();
            results.push({
              size,
              ratio: ratios[i],
              fragmented,
              mode,
              latencyMs: summary(samples),
              plannerMs: summary(planning),
              throughputPerSecond: (repeats * 1000) / samples.reduce((a, b) => a + b),
              physicalBytesPerQuery: physical.reduce((a, b) => a + b) / repeats,
              requestsPerQuery: requests.reduce((a, b) => a + b) / repeats,
              projectedReads: projected.reduce((a, b) => a + b),
              fullReads: full.reduce((a, b) => a + b),
              materializationFallbacks: fallbacks.reduce((a, b) => a + b),
              physicalRequestsPerQuery: physicalRequests.reduce((a, b) => a + b) / repeats,
              rangeRequestsPerQuery: rangeRequests.reduce((a, b) => a + b) / repeats,
              directoryHits: directoryHits.reduce((a, b) => a + b),
              gapBytes: gaps.reduce((a, b) => a + b),
              cpuMicros: cpuDelta.user + cpuDelta.system,
              heapDelta: endHeap.heapUsed - heap.heapUsed,
              rssAfter: endHeap.rss,
              accountedPeakWorkingBytes: db.getMetrics().resources.highWater.workingBytes,
              cold: {
                elapsedMs: cold.elapsedMs,
                physicalBytes: cold.metrics.physicalBytesRead,
                requests: cold.metrics.storageReads,
                reason: cold.metrics.lastMaterializationReason,
                directoryReads: cold.metrics.directoryReads,
                materializationFallbacks: cold.metrics.materializationFallbacks,
              },
              ...(driver === "s3-fixture"
                ? {
                    actualTransportGets: transportRequests - startRequests,
                    actualTransportBytes: transportBytes - startBytes,
                  }
                : {}),
              samplesMs: samples,
            });
          }
      } finally {
        await db.close();
      }
    }
  }
  const output = {
    coreBundleSha256: createHash("sha256")
      .update(await readFile(new URL("../packages/core/dist/index.js", import.meta.url)))
      .digest("hex"),
    benchmarkSha256: createHash("sha256")
      .update(await readFile(new URL(import.meta.url)))
      .digest("hex"),
    runtime: process.version,
    environment: { platform: platform(), cpu: cpus()[0]?.model },
    driver,
    costProfile: resolvedProfile,
    simulatedLatencyMs: latencyMs,
    simulatedBytesPerMs: bandwidth || null,
    configuredIllustrativePrices:
      requestPriceUsd === undefined ? null : { requestPriceUsd, transferPricePerGbUsd },
    repeats,
    warmup,
    initialWarmup,
    control:
      "selective-control sets request coefficients to zero to measure the eligible range alternative; it is not production calibration",
    physicalBytes:
      "Official native driver bytes including envelopes; query snapshots/manifests excluded equally from QueryMetrics; fixture transport includes them",
    memory: "Query resource peak and before/after process samples, not a hard process peak",
    writes,
    results,
  };
  const json = JSON.stringify(output, null, 2);
  if (process.env.BENCH_OUTPUT) await writeFile(process.env.BENCH_OUTPUT, json + "\n");
  else console.log(json);
} finally {
  restore?.();
  if (directory) await rm(directory, { recursive: true, force: true });
}
