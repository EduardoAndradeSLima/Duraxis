import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { setImmediate, setTimeout } from "node:timers/promises";
import { Session } from "node:inspector/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MemoryStorageDriver } from "../packages/storage-memory/dist/index.js";

// Run each implementation in a fresh process, with --expose-gc. The optional
// Inspector sampling includes collected allocations, not just retained objects.
const implementation = process.env.BENCH_LABEL ?? "current";
const core = await import(
  pathToFileURL(resolve(process.env.BENCH_CORE_PATH ?? "packages/core/dist/index.js")).href
);
const iterations = Number(process.env.BENCH_ITERATIONS ?? 100);
const sizes = (process.env.BENCH_SIZES ?? "256,32768,262144").split(",").map(Number);
if (
  !Number.isSafeInteger(iterations) ||
  iterations < 10 ||
  sizes.some((n) => !Number.isSafeInteger(n) || n < 1)
)
  throw Error("Invalid benchmark configuration");
const session = new Session();
session.connect();
console.log(
  JSON.stringify({
    implementation,
    node: process.version,
    platform: process.platform,
    iterations,
    sizes,
    exposeGc: !!globalThis.gc,
    samplingInterval: 32768,
  }),
);
for (const size of sizes) {
  for (const workload of ["validate-encode", "insert", "update", "indexed-update", "batch-20"]) {
    const schema = core.normalizeCollection({
      name: "items",
      fields: {
        id: { type: "number", primary: true },
        data: { type: "json" },
        count: { type: "number" },
      },
      indexes:
        workload === "indexed-update" ? [{ name: "by_count", unique: false, field: "count" }] : [],
    });
    const payload = {
      text: "x".repeat(size),
      array: Array.from({ length: 32 }, (_, i) => ({ value: i })),
    };
    const input = { data: payload, count: 0 };
    const db = new core.DuraxisDatabase({
      storage: new MemoryStorageDriver({ maxStoredBytes: 512 * 1024 * 1024 }),
      resources: {
        maxStorageReadBytes: 1024 * 1024,
        maxTransactionWorkingBytes: 256 * 1024 * 1024,
        maxDatabaseWorkingBytes: 512 * 1024 * 1024,
      },
    });
    await db.defineCollection(schema);
    if (workload === "update" || workload === "indexed-update")
      await db.transaction((tx) => tx.insertDocument("items", { id: 0, ...input }));
    let next = 1;
    const operation = async () => {
      if (workload === "validate-encode")
        return core.encodeDocument(core.validateDocument(schema, input)).byteLength;
      if (workload === "insert")
        return db.transaction((tx) => tx.insertDocument("items", { id: next++, ...input }));
      if (workload === "update" || workload === "indexed-update")
        return db.transaction((tx) => tx.updateDocument("items", 0, { ...input, count: next++ }));
      // Reuse keys by updating: fixed-size dataset avoids history/retained-row
      // growth dominating the comparison of batch document processing.
      return db.transaction(async (tx) => {
        for (let i = 0; i < 20; i++)
          await tx.upsertDocument("items", { id: i, ...input, count: next++ });
      });
    };
    const samples = workload === "batch-20" ? Math.min(iterations, 20) : iterations;
    for (let i = 0; i < (workload === "batch-20" ? 3 : 10); i++) await operation();
    globalThis.gc?.();
    const startMemory = process.memoryUsage();
    let peakHeap = startMemory.heapUsed,
      peakRss = startMemory.rss;
    await session.post("HeapProfiler.startSampling", {
      samplingInterval: 32768,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    const delay = monitorEventLoopDelay({ resolution: 1 });
    delay.enable();
    await setTimeout(10);
    delay.reset();
    const times = [],
      started = performance.now();
    for (let i = 0; i < samples; i++) {
      const before = performance.now();
      await operation();
      times.push(performance.now() - before);
      const memory = process.memoryUsage();
      peakHeap = Math.max(peakHeap, memory.heapUsed);
      peakRss = Math.max(peakRss, memory.rss);
      await setImmediate();
    }
    const elapsed = performance.now() - started;
    await setTimeout(5);
    delay.disable();
    const { profile } = await session.post("HeapProfiler.stopSampling");
    const allocations = new Map();
    const visit = (node) => {
      const name = node.callFrame.functionName || "(anonymous)";
      allocations.set(name, (allocations.get(name) ?? 0) + node.selfSize);
      node.children.forEach(visit);
    };
    visit(profile.head);
    const endMemory = process.memoryUsage();
    globalThis.gc?.();
    const retainedMemory = process.memoryUsage();
    times.sort((a, b) => a - b);
    const percentile = (p) => times[Math.min(times.length - 1, Math.ceil(times.length * p) - 1)];
    console.log(
      JSON.stringify({
        implementation,
        workload,
        payloadBytes: size,
        iterations: samples,
        documentsPerOperation: workload === "batch-20" ? 20 : 1,
        throughputDocumentsPerSecond:
          (samples * (workload === "batch-20" ? 20 : 1) * 1000) / elapsed,
        latencyMs: { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) },
        eventLoopDelayMs: {
          p50: delay.percentile(50) / 1e6,
          p95: delay.percentile(95) / 1e6,
          p99: delay.percentile(99) / 1e6,
          max: delay.max / 1e6,
        },
        memory: { start: startMemory, end: endMemory, afterGc: retainedMemory, peakHeap, peakRss },
        sampledAllocatedBytes: [...allocations.values()].reduce((a, b) => a + b, 0),
        topAllocations: [...allocations]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 15)
          .map(([name, bytes]) => ({ name, bytes })),
      }),
    );
    await db.close({ closeStorage: true });
  }
}
session.disconnect();
