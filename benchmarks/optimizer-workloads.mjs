import { performance } from "node:perf_hooks";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { DuraxisDatabase } from "../packages/core/dist/index.js";
import { MemoryStorageDriver } from "../packages/storage-memory/dist/index.js";

const driver = process.env.BENCH_DRIVER ?? "memory";
const repeats = Number(process.env.BENCH_REPEATS ?? 40);
const mixed = process.env.BENCH_MIXED === "1";
let storage, directory, restore;
if (driver === "memory") storage = new MemoryStorageDriver();
else if (driver === "disk") {
  const { AsyncDiskStorageDriver } = await import("../packages/storage-disk/dist/index.js");
  directory = await mkdtemp(join(tmpdir(), "duraxis-workloads-"));
  storage = await AsyncDiskStorageDriver.open({ directory });
} else if (driver === "s3-fixture") {
  const { FakeS3Transport } =
    await import("../packages/storage-s3/src/__test__/driver/fake-s3.transport.ts");
  const require = createRequire(new URL("../packages/storage-s3/package.json", import.meta.url));
  const { S3Client } = require("@aws-sdk/client-s3");
  const { S3StorageDriver } = await import("../packages/storage-s3/dist/index.js");
  const fixture = new FakeS3Transport(),
    previous = S3Client.prototype.send;
  S3Client.prototype.send = (command) => fixture.send(command);
  restore = () => {
    S3Client.prototype.send = previous;
  };
  storage = new S3StorageDriver({
    bucket: "duraxis-tests",
    client: { region: "us-east-1", credentials: { accessKeyId: "test", secretAccessKey: "test" } },
  });
} else throw new Error("Choose memory, disk or s3-fixture");
const resources = {
  maxDocumentBytes: 2 * 1024 * 1024,
  maxStorageReadBytes: 4 * 1024 * 1024,
  maxQueryWorkingBytes: 128 * 1024 * 1024,
};
const optimizer = { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } };
let db;
const scalarSchema = {
  name: "items",
  fields: {
    id: { type: "number", primary: true },
    group: { type: "number", required: true },
    body: { type: "string", required: true },
  },
  indexes: [{ name: "group", field: "group", unique: false }],
};
try {
  const formatWrites = [];
  for (const recordFormat of ["json", "segmented"]) {
    const namespace = `format-${recordFormat}`;
    db = new DuraxisDatabase({ storage, namespace, recordFormat, resources });
    const before = storage.getMetrics(),
      started = performance.now();
    await db.defineCollection(scalarSchema);
    for (const size of [1024, 10240, 102400, 1048576])
      await db.transaction((tx) =>
        tx.insertDocument("items", { id: size, group: 1, body: "x".repeat(size) }),
      );
    const after = storage.getMetrics();
    const records = [];
    for (const entry of await storage.list(`${namespace}/objects/`))
      records.push((await storage.get(entry.key)).data.byteLength);
    formatWrites.push({
      recordFormat,
      records,
      objectCount: records.length,
      totalRecordBytes: records.reduce((a, b) => a + b),
      adapterWrites: after.writes - before.writes,
      adapterBytesWritten: after.bytesWritten - before.bytesWritten,
      elapsedMs: performance.now() - started,
    });
    await db.close();
  }
  const workloadOptions = {
    storage,
    namespace: "workloads",
    recordFormat: "segmented",
    resources,
    optimizer,
    cursorEncryption: { activeKeyId: "bench", keys: { bench: new Uint8Array(32).fill(3) } },
  };
  db = new DuraxisDatabase(workloadOptions);
  await db.defineCollection(scalarSchema);
  await db.defineCollection({
    name: "children",
    fields: {
      id: { type: "number", primary: true },
      parent: { type: "number", required: true },
      value: { type: "number", required: true },
      body: { type: "string", required: true },
    },
    indexes: [
      {
        name: "parent_value",
        unique: false,
        fields: [
          { field: "parent", order: "ASC" },
          { field: "value", order: "ASC" },
        ],
      },
    ],
  });
  for (let start = 0; start < 64; start += 16)
    await db.transaction(async (tx) => {
      for (let id = start; id < start + 16; id++) {
        await tx.insertDocument("items", { id, group: id % 4, body: "x".repeat(100000) });
        for (let child = 0; child < 2; child++)
          await tx.insertDocument("children", {
            id: id * 2 + child,
            parent: id,
            value: child,
            body: "y".repeat(1024),
          });
      }
    });
  if (mixed) {
    await db.close();
    const jsonWriter = new DuraxisDatabase({
      storage,
      namespace: "workloads",
      recordFormat: "json",
      resources,
    });
    try {
      for (let id = 0; id < 64; id += 2)
        await jsonWriter.transaction((tx) => tx.updateDocument("items", id, { group: id % 4 }));
    } finally {
      await jsonWriter.close();
    }
    db = new DuraxisDatabase(workloadOptions);
  }
  const analysisBefore = storage.getMetrics(),
    analysisStarted = performance.now();
  const statistics = await db.analyze("items", {
    mode: "sample",
    maxRecords: 64,
    maxBytes: 8 * 1024 * 1024,
    maxStorageRequests: 128,
    maxDurationMs: 5000,
    maxWorkingBytes: 16 * 1024 * 1024,
    persist: true,
  });
  await db.analyze("children", { persist: true });
  const analysisAfter = storage.getMetrics();
  const analysis = {
    elapsedMs: performance.now() - analysisStarted,
    requests: analysisAfter.reads - analysisBefore.reads,
    bytes: analysisAfter.bytesRead - analysisBefore.bytesRead,
    writes: analysisAfter.writes - analysisBefore.writes,
    sampleSize: statistics.sampleSize,
    estimatedCount: statistics.recordCount,
    exact: statistics.recordCountExact,
    confidence: statistics.confidence,
  };
  const selected = {
    collection: "items",
    where: { type: "comparison", field: "group", operator: "gte", value: 0 },
    projection: ["group"],
    orderBy: [{ field: "group", direction: "ASC" }],
    limit: 8,
  };
  const first = await db.queryPage(selected);
  const aggregate = {
    collection: "items",
    relational: {
      select: [
        { type: "field", field: "group", alias: "group" },
        { type: "aggregate", function: "count", field: "*", alias: "count" },
      ],
      groupBy: ["group"],
    },
  };
  const joined = {
    collection: "items",
    alias: "p",
    joins: [
      {
        type: "left",
        source: "p",
        alias: "c",
        collection: "children",
        keys: [{ source: "$id", target: "parent" }],
      },
    ],
    relational: {
      select: [
        { type: "field", field: "p.id", alias: "id" },
        { type: "field", field: "c.value", alias: "value" },
      ],
    },
    limit: 30,
  };
  const primary = {
    collection: "items",
    where: { type: "comparison", field: "$id", operator: "eq", value: 5 },
    projection: ["group"],
  };
  const results = [];
  const workloads = [
    ["covering-aggregate", (options) => db.aggregateAll(aggregate, options)],
    ["covering-left-join", (options) => db.aggregateAll(joined, options)],
    [
      "cursor-continuation",
      (options) => db.queryPage({ ...selected, cursor: first.nextCursor }, options),
    ],
    [
      "four-concurrent-projections",
      (options) =>
        Promise.all(
          Array.from({ length: 4 }, (_, i) =>
            db.queryAll(
              mixed ? { ...primary, where: { ...primary.where, value: 4 + (i % 2) } } : primary,
              options,
            ),
          ),
        ),
    ],
  ];
  const percentile = (a, p) => [...a].sort((x, y) => x - y)[Math.ceil(a.length * p) - 1];
  for (const [name, run] of workloads) {
    for (let i = 0; i < 20; i++) await run();
    const samples = [],
      observations = [],
      cpu = process.cpuUsage();
    for (let i = 0; i < repeats; i++) {
      const started = performance.now();
      await run({ onMetrics: (m) => observations.push(m) });
      samples.push(performance.now() - started);
    }
    const used = process.cpuUsage(cpu);
    results.push({
      name,
      repeats,
      warmup: 20,
      queriesPerOperation: name.startsWith("four") ? 4 : 1,
      latencyMs: {
        p50: percentile(samples, 0.5),
        p95: percentile(samples, 0.95),
        p99: percentile(samples, 0.99),
      },
      requestsPerOperation: observations.reduce((n, m) => n + m.storageReads, 0) / repeats,
      physicalBytesPerOperation:
        observations.reduce((n, m) => n + m.physicalBytesRead, 0) / repeats,
      planningMsPerOperation: observations.reduce((n, m) => n + m.planningDurationMs, 0) / repeats,
      indexOnlyExecutions: observations.reduce((n, m) => n + m.indexOnlyExecutions, 0),
      cpuMicros: used.user + used.system,
      samplesMs: samples,
    });
  }
  const confidenceBefore = (await db.explain(selected)).optimizer.statisticsConfidence;
  const beforeMutation = storage.getMetrics(),
    mutationStarted = performance.now();
  for (let id = 0; id < 20; id++)
    await db.transaction((tx) => tx.updateDocument("items", id, { group: (id + 1) % 4 }));
  const afterMutation = storage.getMetrics();
  const mutations = {
    count: 20,
    elapsedMs: performance.now() - mutationStarted,
    requests: afterMutation.reads - beforeMutation.reads,
    writes: afterMutation.writes - beforeMutation.writes,
    confidenceBefore,
    confidenceAfter: (await db.explain(selected)).optimizer.statisticsConfidence,
    statistics: (await db.explain(selected)).optimizer.statistics,
  };
  const refreshStarted = performance.now();
  const refreshBefore = storage.getMetrics();
  await db.analyze("items", {
    mode: "sample",
    maxRecords: 64,
    maxBytes: 8 * 1024 * 1024,
    persist: true,
  });
  const refreshAfter = storage.getMetrics();
  const refresh = {
    elapsedMs: performance.now() - refreshStarted,
    requests: refreshAfter.reads - refreshBefore.reads,
    writes: refreshAfter.writes - refreshBefore.writes,
    confidence: (await db.explain(selected)).optimizer.statisticsConfidence,
    maintenance: db.getOptimizerMaintenanceStatus(),
  };
  const output = {
    runtime: process.version,
    driver,
    provider:
      driver === "s3-fixture" ? "Local SDK fixture with no synthetic latency; not AWS" : driver,
    recordEncodings: mixed ? "mixed-json-segmented" : "segmented",
    refresh,
    formatWrites,
    analysis,
    results,
    mutations,
  };
  const json = JSON.stringify(output, null, 2) + "\n";
  if (process.env.BENCH_OUTPUT) await writeFile(process.env.BENCH_OUTPUT, json);
  else console.log(json);
} finally {
  await db?.close();
  if (driver === "disk") await storage.close();
  restore?.();
  if (directory) await rm(directory, { recursive: true, force: true });
}
