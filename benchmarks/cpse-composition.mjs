import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { writeFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { cpus, platform } from "node:os";
import * as current from "../packages/core/dist/index.js";
import { MemoryStorageDriver } from "../packages/storage-memory/dist/index.js";
if (!process.env.CPSE_BASELINE_CORE_PATH)
  throw new Error("Set CPSE_BASELINE_CORE_PATH to the built main Core bundle");
const baselinePath = resolve(process.env.CPSE_BASELINE_CORE_PATH);
const main = await import(pathToFileURL(baselinePath).href);
const results = [];
async function paired(name, runs, { warmup = 100, window = 20, repeats = 60 } = {}) {
  for (let i = 0; i < warmup; i++) for (const run of runs) await run();
  const samples = [[], []];
  for (let i = 0; i < repeats; i++)
    for (const side of i % 2 ? [1, 0] : [0, 1]) {
      const start = performance.now();
      for (let j = 0; j < window; j++) await runs[side]();
      samples[side].push((performance.now() - start) / window);
    }
  const summary = (a) => {
    const b = a.toSorted((x, y) => x - y);
    return {
      p50: b[Math.floor(b.length * 0.5)],
      p95: b[Math.floor(b.length * 0.95)],
      samplesMs: a,
    };
  };
  const baseline = summary(samples[0]),
    candidate = summary(samples[1]);
  const row = {
    name,
    warmup,
    window,
    repeats,
    main: baseline,
    current: candidate,
    changePercent: 100 * (candidate.p50 / baseline.p50 - 1),
  };
  results.push(row);
  console.log(name, row.changePercent.toFixed(2) + "%");
}
const value = { text: "x".repeat(32768), values: Array.from({ length: 128 }, (_, i) => i) };
await paired(
  "record encoding",
  [() => main.encodeDocument(value), () => current.encodeDocument(value)],
  { warmup: 5000, window: 500, repeats: 60 },
);
const storage = [new MemoryStorageDriver(), new MemoryStorageDriver()];
const runtimes = [main, current];
const nodes = runtimes.map(
  (core, i) => new core.BPlusTreeNodeStore(storage[i], { namespace: "bench" }),
);
const trees = runtimes.map((core, i) => new core.BPlusTree(nodes[i], { maxKeys: 8 }));
const operations = Array.from({ length: 128 }, (_, i) => ({
  type: "put",
  key: Buffer.from(i.toString().padStart(4, "0")),
  value: Buffer.alloc(64, i),
}));
const roots = await Promise.all(trees.map((tree) => tree.batch(null, operations)));
await paired(
  "point lookup",
  trees.map((tree, i) => () => tree.get(roots[i], operations[64].key)),
  { warmup: 1000, window: 100, repeats: 60 },
);
await paired(
  "range scan",
  trees.map((tree, i) => async () => {
    let count = 0;
    for await (const row of tree.scan(roots[i], {
      gte: operations[32].key,
      lt: operations[64].key,
    }))
      count++;
    assert.equal(count, 32);
  }),
  { warmup: 500, window: 20, repeats: 60 },
);
await paired(
  "page encoding and write",
  nodes.map(
    (node) => () => node.write({ type: "leaf", keys: ["01", "02"], values: ["AQ==", "Ag=="] }),
  ),
  { warmup: 200, window: 20, repeats: 60 },
);
const epochs = [0, 0];
await paired(
  "batch 20",
  trees.map((tree, i) => async () => {
    epochs[i]++;
    roots[i] = await tree.batch(
      roots[i],
      operations.slice(0, 20).map((op) => ({ ...op, value: Buffer.alloc(64, epochs[i] % 255) })),
    );
  }),
  { warmup: 20, window: 1, repeats: 80 },
);
for (const mode of ["full-document", "adaptive"]) {
  const databases = [];
  for (let i = 0; i < 2; i++) {
    const core = runtimes[i],
      driver = new MemoryStorageDriver();
    const db = new core.DuraxisDatabase({
      storage: driver,
      recordFormat: "segmented",
      optimizer: {
        strategy: "cost-based",
        statistics: { autoAnalyze: false, persist: false },
        storageProfile: { ...core.STORAGE_COST_PROFILES.memory, requestCost: 0, randomReadCost: 0 },
        materialization: { strategy: mode },
      },
    });
    await db.defineCollection({
      name: "items",
      fields: {
        id: { type: "number", primary: true },
        a: { type: "string" },
        b: { type: "string" },
        m: { type: "json" },
      },
      indexes: [],
    });
    await db.transaction((tx) =>
      tx.insertDocument("items", {
        id: 1,
        a: "a".repeat(100),
        b: "b".repeat(100),
        m: { data: "x".repeat(100000) },
      }),
    );
    databases.push(db);
  }
  const query = {
    collection: "items",
    where: { type: "comparison", field: "$id", operator: "eq", value: 1 },
    projection: ["a", "b"],
  };
  const metrics = [];
  await paired(
    "segmented " + mode,
    databases.map((db, i) => () => db.queryAll(query, { onMetrics: (m) => (metrics[i] = m) })),
    { warmup: 1000, window: 20, repeats: 60 },
  );
  for (const key of ["physicalBytesRead", "physicalStorageRequests", "rangeRequests"])
    assert.equal(metrics[0][key], metrics[1][key], key);
  results.at(-1).io = Object.fromEntries(
    ["physicalBytesRead", "physicalStorageRequests", "rangeRequests"].map((key) => [
      key,
      metrics[0][key],
    ]),
  );
  for (const db of databases) await db.close();
}
const output = JSON.stringify(
  {
    node: process.version,
    platform: platform(),
    cpu: cpus()[0]?.model,
    baselineSha256: createHash("sha256")
      .update(await readFile(baselinePath))
      .digest("hex"),
    currentSha256: createHash("sha256")
      .update(await readFile(new URL("../packages/core/dist/index.js", import.meta.url)))
      .digest("hex"),
    benchmarkSha256: createHash("sha256")
      .update(await readFile(new URL(import.meta.url)))
      .digest("hex"),
    driver: "memory",
    method:
      "One process; alternating runtime order per window; warmed implementations; identical data and options; 20% p50 investigation threshold",
    results,
  },
  null,
  2,
);
if (process.env.BENCH_OUTPUT) await writeFile(process.env.BENCH_OUTPUT, output + "\n");
else console.log(output);
