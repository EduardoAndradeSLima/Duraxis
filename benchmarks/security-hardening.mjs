import { createHash } from "node:crypto";
import { mkdtemp, rm, open, readFile } from "node:fs/promises";
import { tmpdir, platform, release, cpus } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { Session } from "node:inspector/promises";

const root = resolve(process.env.BENCH_ROOT ?? ".");
const load = (name) => import(pathToFileURL(join(root, "packages", name, "dist/index.js")).href);
const { MemoryStorageDriver } = await load("storage-memory");
const { AsyncDiskStorageDriver } = await load("storage-disk");
const { DuraxisDatabase, BPlusTree, BPlusTreeNodeStore, BPlusTreeValidator } = await load("core");
const keys = { namespace: "__duraxis/v1" };
const buildDigests = Object.fromEntries(
  await Promise.all(
    ["core", "storage-memory", "storage-disk", "storage-s3"].map(async (name) => [
      name,
      createHash("sha256")
        .update(await readFile(join(root, "packages", name, "dist/index.js")))
        .digest("hex"),
    ]),
  ),
);
const count = Number(process.env.BENCH_SECURITY_SIZE ?? 300);
if (!Number.isSafeInteger(count) || count < 20 || count > 10000)
  throw new Error("Invalid benchmark size");
const encode = (v) => new TextEncoder().encode(v);
const rows = [];
const absent = { condition: { type: "if-absent" } };
// Count actual Node FileHandle.sync invocations equally for both implementations.
const probeDirectory = await mkdtemp(join(tmpdir(), "duraxis-sync-probe-"));
const probe = await open(join(probeDirectory, "probe"), "w");
const handlePrototype = Object.getPrototypeOf(probe);
const nativeSync = handlePrototype.sync;
let filesystemSyncs = 0;
handlePrototype.sync = function (...args) {
  filesystemSyncs++;
  return Reflect.apply(nativeSync, this, args);
};
await probe.close();
await rm(probeDirectory, { recursive: true, force: true });

async function sample(name, iterations, operation, storage) {
  const delays = monitorEventLoopDelay({ resolution: 1 });
  delays.enable();
  let peakHeap = 0,
    peakRss = 0;
  const memory = () => {
    const m = process.memoryUsage();
    peakHeap = Math.max(peakHeap, m.heapUsed);
    peakRss = Math.max(peakRss, m.rss);
  };
  memory();
  const sampler = setInterval(memory, 5);
  const inspector = new Session();
  inspector.connect();
  await inspector.post("HeapProfiler.startSampling", {
    samplingInterval: 32768,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  const before = storage?.getMetrics?.();
  const syncsBefore = filesystemSyncs;
  const maintenance = [];
  const cpu = process.cpuUsage(),
    started = performance.now(),
    latencies = [];
  try {
    for (let i = 0; i < iterations; i++) {
      const start = performance.now();
      const result = await operation(i);
      if (result && typeof result === "object" && "scanned" in result && maintenance.length < 32)
        maintenance.push(result);
      latencies.push(performance.now() - start);
    }
  } finally {
    clearInterval(sampler);
    memory();
    delays.disable();
  }
  const elapsedMs = performance.now() - started;
  const cpuUsed = process.cpuUsage(cpu);
  const after = storage?.getMetrics?.();
  const { profile } = await inspector.post("HeapProfiler.stopSampling");
  inspector.disconnect();
  let sampledAllocatedBytes = 0;
  const walk = (node) => {
    sampledAllocatedBytes += node.selfSize;
    for (const child of node.children) walk(child);
  };
  walk(profile.head);
  latencies.sort((a, b) => a - b);
  const percentile = (q) =>
    latencies[Math.min(latencies.length - 1, Math.floor(q * latencies.length))];
  const metrics =
    before && after
      ? Object.fromEntries(Object.keys(after).map((key) => [key, after[key] - (before[key] ?? 0)]))
      : null;
  rows.push({
    name,
    filesystemSyncs: filesystemSyncs - syncsBefore,
    maintenance,
    iterations,
    elapsedMs,
    operationsPerSecond: (iterations * 1000) / elapsedMs,
    latencyMs: {
      p50: percentile(0.5),
      p95: percentile(0.95),
      p99: iterations >= 100 ? percentile(0.99) : null,
      p999: iterations >= 10000 ? percentile(0.999) : null,
    },
    peakHeap,
    peakRss,
    sampledAllocatedBytes,
    cpu: cpuUsed,
    eventLoopDelayMs: {
      mean: Number.isFinite(delays.mean) ? delays.mean / 1e6 : null,
      max: Number.isFinite(delays.mean) ? delays.max / 1e6 : null,
    },
    storage: metrics,
  });
}
const memory = new MemoryStorageDriver();
await sample(
  "memory-put",
  count,
  (i) => memory.put(`key${i}`, encode("x".repeat(256)), absent),
  memory,
);
await sample("memory-get", count * 4, (i) => memory.get(`key${i % count}`), memory);
const directory = await mkdtemp(join(tmpdir(), "duraxis-hardening-bench-"));
let disk;
try {
  disk = await AsyncDiskStorageDriver.open({ directory });
  await sample(
    "disk-put",
    count,
    (i) => disk.put(`key${i}`, encode("x".repeat(256)), absent),
    disk,
  );
  await sample("disk-get", count * 4, (i) => disk.get(`key${i % count}`), disk);
  await sample("disk-compaction", 5, () => disk.compact(), disk);
  await disk.close();
  await sample("disk-recovery", 10, async () => {
    disk = await AsyncDiskStorageDriver.open({ directory });
    await disk.close();
  });
} finally {
  await disk?.close();
  await rm(directory, { recursive: true, force: true });
}
const storage = new MemoryStorageDriver();
const tree = new BPlusTree(new BPlusTreeNodeStore(storage, keys));
let treeRoot = null;
await sample(
  "tree-put",
  count,
  async (i) => {
    treeRoot = await tree.put(treeRoot, encode(String(i).padStart(5, "0")), encode(String(i)));
  },
  storage,
);
await sample(
  "tree-get",
  count * 4,
  (i) => tree.get(treeRoot, encode(String(i % count).padStart(5, "0"))),
  storage,
);
await sample(
  "tree-validation",
  10,
  () => new BPlusTreeValidator(new BPlusTreeNodeStore(storage, keys)).validate(treeRoot),
  storage,
);
const dbStorage = new MemoryStorageDriver();
const db = new DuraxisDatabase({ storage: dbStorage });
let firstId;
await sample(
  "transaction-put",
  count,
  (i) =>
    db.transaction((tx) => {
      firstId ??= tx.id;
      tx.put(`key${i}`, encode(String(i)));
    }),
  dbStorage,
);
await sample(
  "transaction-get",
  count * 2,
  (i) => db.transaction((tx) => tx.get(`key${i % count}`)),
  dbStorage,
);
await sample(
  "batch-20",
  20,
  (i) =>
    db.transaction((tx) => {
      for (let j = 0; j < 20; j++) tx.put(`batch${i}/${j}`, encode(String(j)));
    }),
  dbStorage,
);
await sample("outcome-oldest", 20, () => db.getCommitStatus(firstId), dbStorage);
await sample("history-verification", 10, () => db.verifyHistory(), dbStorage);
await db.checkpointHistory();
await sample(
  "gc-dry-run",
  5,
  () => db.collectGarbage(dbStorage, { dryRun: true, olderThanMs: 0 }),
  dbStorage,
);
await sample(
  "gc-destructive",
  1,
  () => db.collectGarbage(dbStorage, { dryRun: false, exclusiveMaintenance: true, olderThanMs: 0 }),
  dbStorage,
);
await db.close();
console.log(
  JSON.stringify(
    {
      buildDigests,
      commit: execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      dirty: !!execFileSync("git", ["-C", root, "status", "--porcelain"], {
        encoding: "utf8",
      }).trim(),
      node: process.version,
      os: { platform: platform(), release: release(), cpu: cpus()[0]?.model },
      count,
      instrumentation:
        "5ms sampled memory; 32KiB statistical allocation sampling; no hardware cache isolation; p999 omitted below 10000 observations",
      rows,
    },
    null,
    2,
  ),
);

handlePrototype.sync = nativeSync;
