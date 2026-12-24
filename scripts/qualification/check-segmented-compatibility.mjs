import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, symlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { Session } from "node:inspector";
import { DuraxisDatabase } from "../../packages/core/dist/index.js";
import { MemoryStorageDriver } from "../../packages/storage-memory/dist/index.js";

const baseline = "ca04bb15130837347f3b39de36c3fab097f6d257";
const root = resolve(import.meta.dirname, "../..");
const directory = await mkdtemp(join(tmpdir(), "duraxis-format-compatibility-"));
try {
  const archive = execFileSync("git", ["archive", baseline, "packages/core/src"], {
    cwd: root,
    maxBuffer: 32 * 1024 * 1024,
  });
  execFileSync("tar", ["-x", "-C", directory], { input: archive });
  await symlink(join(root, "packages/core/node_modules"), join(directory, "node_modules"));
  await writeFile(join(directory, "package.json"), JSON.stringify({ type: "module" }));
  await build({
    configFile: false,
    logLevel: "silent",
    build: {
      target: "node24",
      minify: false,
      outDir: join(directory, "dist"),
      lib: {
        entry: join(directory, "packages/core/src/index.ts"),
        formats: ["es"],
        fileName: () => "index.js",
      },
      rollupOptions: { external: [/^node:/, "@duraxis/storage"] },
    },
  });
  const previous = await import(pathToFileURL(join(directory, "dist/index.js")).href);
  const storage = new MemoryStorageDriver();
  const schema = {
    name: "items",
    fields: { id: { type: "number", primary: true }, value: { type: "string", required: true } },
    indexes: [],
  };
  let db = new DuraxisDatabase({ storage });
  await db.defineCollection(schema);
  await db.transaction((tx) => tx.insertDocument("items", { id: 1, value: "legacy" }));
  await db.close();
  const old = new previous.DuraxisDatabase({ storage });
  await old.transaction((tx) => tx.insertDocument("items", { id: 2, value: "old runtime" }));
  assert.equal((await old.queryAll({ collection: "items" })).length, 2);
  await old.close();
  db = new DuraxisDatabase({ storage, recordFormat: "segmented" });
  await db.transaction((tx) => tx.updateDocument("items", 1, { value: "segmented" }));
  await db.close();
  const incompatible = new previous.DuraxisDatabase({ storage });
  // Opening and operations on unaffected JSON keys do not inspect every reference.
  assert.equal((await incompatible.getDocument("items", 2)).value, "old runtime");
  const before = storage.getMetrics().writes;
  await incompatible.transaction((tx) => tx.put("legacy-marker", new Uint8Array([1])));
  const writesBeforeUnsupportedReference = storage.getMetrics().writes - before;
  assert.ok(writesBeforeUnsupportedReference > 0);
  const writesBeforeRejectedReads = storage.getMetrics().writes;
  await assert.rejects(
    incompatible.getDocument("items", 1),
    /Invalid or foreign Duraxis object reference/,
  );
  await assert.rejects(
    incompatible.queryAll({ collection: "items" }),
    /Invalid or foreign Duraxis object reference/,
  );
  assert.equal(storage.getMetrics().writes, writesBeforeRejectedReads);
  await incompatible.close();
  db = new DuraxisDatabase({ storage });
  assert.equal((await db.queryAll({ collection: "items" })).length, 2);
  assert.deepEqual(await db.snapshot((reader) => reader.get("legacy-marker")), new Uint8Array([1]));
  await db.verifyIntegrity();
  await db.close();
  const result = {
    baseline,
    oldRuntimeReadsAndWritesJSON: true,
    oldRuntimeOpensMixedNamespace: true,
    oldRuntimeReadsUnaffectedJSON: true,
    oldRuntimeMutatesBeforeUnsupportedReference: true,
    writesBeforeUnsupportedReference,
    oldRuntimeRejectsSegmentedReference: true,
    newRuntimeReopensMixedV1: true,
  };
  await mkdir(join(root, "benchmarks/results"), { recursive: true });
  await writeFile(
    join(root, "benchmarks/results/segmented-compatibility-v1.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(JSON.stringify(result));
  if (process.env.BENCH_COMPAT_PERF === "1") {
    const cases = [];
    for (let round = 0; round < 3; round++) {
      const implementations = [
        ["reference", previous.DuraxisDatabase],
        ["current", DuraxisDatabase],
      ];
      if (round % 2) implementations.reverse();
      for (const [implementation, Database] of implementations)
        for (const strategy of round % 2
          ? ["cost-based", "rule-based"]
          : ["rule-based", "cost-based"]) {
          const raw = new MemoryStorageDriver();
          const instance = new Database({
            storage: raw,
            optimizer: { strategy, statistics: { autoAnalyze: false, persist: false } },
            resources: { maxQueryWorkingBytes: 128 * 1024 * 1024 },
          });
          try {
            await instance.defineCollection(schema);
            for (let start = 0; start < 100; start += 10)
              await instance.transaction(async (tx) => {
                for (let id = start; id < start + 10; id++)
                  await tx.insertDocument("items", { id, value: "x".repeat(100000) });
              });
            if (strategy === "cost-based")
              await instance.analyze("items", { maxBytes: 32 * 1024 * 1024 });
            const query = {
              collection: "items",
              where: { type: "comparison", field: "$id", operator: "eq", value: 1 },
            };
            for (let i = 0; i < 800; i++) await instance.queryAll(query);
            globalThis.gc?.();
            const inspector = process.env.BENCH_PROFILE_DIR ? new Session() : undefined;
            const inspect = (method, params = {}) =>
              new Promise((resolve, reject) =>
                inspector.post(method, params, (error, result) =>
                  error ? reject(error) : resolve(result),
                ),
              );
            if (inspector) {
              inspector.connect();
              await inspect("Profiler.enable");
              await inspect("Profiler.setSamplingInterval", { interval: 100 });
              await inspect("Profiler.start");
            }
            const before = raw.getMetrics(),
              cpu = process.cpuUsage(),
              samples = [],
              planning = [];
            for (let i = 0; i < 400; i++) {
              const started = performance.now();
              await instance.queryAll(query);
              samples.push(performance.now() - started);
            }
            const after = raw.getMetrics(),
              usedCpu = process.cpuUsage(cpu);
            if (inspector) {
              const result = await inspect("Profiler.stop");
              inspector.disconnect();
              await mkdir(process.env.BENCH_PROFILE_DIR, { recursive: true });
              await writeFile(
                join(process.env.BENCH_PROFILE_DIR, `${implementation}-${strategy}-${round}.json`),
                JSON.stringify(result.profile),
              );
            }
            for (let i = 0; i < 20; i++)
              await instance.queryAll(query, {
                onMetrics: (metrics) => planning.push(metrics.planningDurationMs),
              });
            const percentile = (values, p) =>
              [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
            cases.push({
              round,
              implementation,
              strategy,
              documentBytes: 100000,
              records: 100,
              warmup: 800,
              repeats: 400,
              latencyMs: {
                p50: percentile(samples, 0.5),
                p95: percentile(samples, 0.95),
                p99: percentile(samples, 0.99),
              },
              executionPlanningMs: planning.length
                ? { p50: percentile(planning, 0.5), p95: percentile(planning, 0.95) }
                : null,
              requestsPerQuery: (after.reads - before.reads) / 400,
              payloadBytesPerQuery: (after.bytesRead - before.bytesRead) / 400,
              cpuMicros: usedCpu.user + usedCpu.system,
              samplesMs: samples,
            });
          } finally {
            await instance.close();
          }
        }
    }
    await writeFile(
      process.env.BENCH_COMPAT_OUTPUT ??
        join(root, "benchmarks/results/primary-qualification.json"),
      JSON.stringify(
        {
          baseline,
          runtime: process.version,
          driver: "memory",
          note: "Same-process sequential builds with minification disabled, identical current Memory driver, explicit GC between cases; no remote environment",
          cases,
        },
        null,
        2,
      ) + "\n",
    );
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
