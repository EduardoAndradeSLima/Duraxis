import { performance } from "node:perf_hooks";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir, cpus, platform } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { DuraxisDatabase } from "../packages/core/dist/index.js";
import { MemoryStorageDriver } from "../packages/storage-memory/dist/index.js";

const size = Number(process.env.BENCH_SIZE ?? 1000);
const repeats = Number(process.env.BENCH_REPEATS ?? 20);
const warmup = Number(process.env.BENCH_WARMUP ?? 20);
const documentBytes = Number(process.env.BENCH_DOCUMENT_BYTES ?? 10000);
const strategy = process.env.BENCH_OPTIMIZER ?? "rule-based";
const driver = process.env.BENCH_DRIVER ?? "memory";
if (![size, repeats, documentBytes].every((n) => Number.isSafeInteger(n) && n > 0))
  throw new Error("Benchmark settings must be positive integers");
let directory, restore, fixture, storage;
let transportGets = 0,
  transportBytes = 0;
if (driver === "memory") storage = new MemoryStorageDriver();
else if (driver === "disk") {
  const { AsyncDiskStorageDriver } = await import("../packages/storage-disk/dist/index.js");
  directory = await mkdtemp(join(tmpdir(), "duraxis-optimizer-"));
  storage = await AsyncDiskStorageDriver.open({ directory });
} else if (driver === "s3-fixture") {
  const { FakeS3Transport } =
    await import("../packages/storage-s3/src/__test__/driver/fake-s3.transport.ts");
  const require = createRequire(new URL("../packages/storage-s3/package.json", import.meta.url));
  const { S3Client, GetObjectCommand } = require("@aws-sdk/client-s3");
  const { S3StorageDriver } = await import("../packages/storage-s3/dist/index.js");
  fixture = new FakeS3Transport();
  fixture.before = (command) => {
    if (command instanceof GetObjectCommand) {
      transportGets++;
      transportBytes +=
        fixture.entries.get(`${command.input.Bucket}/${command.input.Key}`)?.body.byteLength ?? 0;
    }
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
} else throw new Error("Choose memory, disk or s3-fixture; no live AWS mode is provided");
const db = new DuraxisDatabase({
  storage,
  optimizer: {
    strategy,
    storageProfile: driver === "s3-fixture" ? "s3" : driver,
    statistics: { autoAnalyze: false, persist: false },
  },
  resources: {
    maxQueryDurationMs: 300000,
    maxSnapshotLifetimeMs: 300000,
    maxTransactionDurationMs: 300000,
    maxDocumentBytes: Math.max(1024 * 1024, documentBytes + 4096),
    maxStorageReadBytes: Math.max(4 * 1024 * 1024, documentBytes + 65536),
    maxQueryWorkingBytes: 256 * 1024 * 1024,
  },
});
const results = [];
try {
  await db.defineCollection({
    name: "items",
    fields: {
      id: { type: "string", primary: true },
      active: { type: "boolean", required: true },
      category: { type: "string", required: true },
      payload: { type: "string", required: true },
    },
    indexes: [
      { name: "active", fields: [{ field: "active", order: "ASC" }], unique: false },
      { name: "category", fields: [{ field: "category", order: "ASC" }], unique: false },
    ],
  });
  const batchSize = Math.max(
    1,
    Math.min(
      250,
      Math.floor(((documentBytes > 65536 ? 1 : 16) * 1024 * 1024) / (documentBytes + 1024)),
    ),
  );
  for (let start = 0; start < size; start += batchSize)
    await db.transaction(async (tx) => {
      for (let i = start; i < Math.min(start + batchSize, size); i++)
        await tx.upsertDocument("items", {
          id: String(i).padStart(8, "0"),
          active: i % 100 !== 0,
          category: `category-${i % 100}`,
          payload: "x".repeat(documentBytes),
        });
    });
  let analysisMs, analysisReads, analysisBytes;
  if (strategy !== "rule-based") {
    const before = storage.getMetrics();
    const started = performance.now();
    await db.analyze("items", { maxRecords: size, maxBytes: size * (documentBytes + 65536) });
    analysisMs = performance.now() - started;
    const after = storage.getMetrics();
    analysisReads = after.reads - before.reads;
    analysisBytes = after.bytesRead - before.bytesRead;
  }
  const workloads = [
    ["primary", { where: { type: "comparison", field: "$id", operator: "eq", value: "00000001" } }],
    [
      "unselective-index",
      {
        where: { type: "comparison", field: "active", operator: "eq", value: true },
        projection: ["category"],
      },
    ],
    [
      "selective-index",
      {
        where: { type: "comparison", field: "category", operator: "eq", value: "category-1" },
        projection: ["active"],
      },
    ],
    [
      "skewed-and",
      {
        where: {
          type: "and",
          predicates: [
            { type: "comparison", field: "active", operator: "eq", value: true },
            { type: "comparison", field: "category", operator: "eq", value: "category-1" },
          ],
        },
        projection: ["category"],
      },
    ],
    [
      "covering-group",
      {
        relational: {
          select: [
            { type: "field", field: "category", alias: "category" },
            { type: "aggregate", function: "count", field: "*", alias: "count" },
          ],
          groupBy: ["category"],
        },
      },
    ],
  ];
  const percentile = (values, p) =>
    [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
  for (const [name, fields] of workloads.filter(
    ([name]) => !process.env.BENCH_WORKLOAD || name === process.env.BENCH_WORKLOAD,
  )) {
    const query = { collection: "items", ...fields };
    let observed;
    const executionOptions = {
      onMetrics: (metrics) => {
        observed = metrics;
      },
    };
    const run = () =>
      query.relational
        ? db.aggregateAll(query, executionOptions)
        : db.queryAll(query, executionOptions);
    for (let i = 0; i < warmup; i++) await run();
    const planning = [],
      optimizerPlanning = [],
      execution = [],
      executionPlanning = [];
    const physical = [];
    const heapBefore = process.memoryUsage().heapUsed;
    const before = storage.getMetrics();
    const beforeTransportGets = transportGets,
      beforeTransportBytes = transportBytes;
    const cpu = process.cpuUsage();
    for (let i = 0; i < repeats; i++) {
      let started = performance.now();
      const explanation = await db.explain(query);
      planning.push(performance.now() - started);
      if (explanation.planningDurationMs !== undefined)
        optimizerPlanning.push(explanation.planningDurationMs);
      started = performance.now();
      await run();
      execution.push(performance.now() - started);
      if (observed) executionPlanning.push(observed.planningDurationMs);
      physical.push(
        Object.fromEntries(
          [
            "physicalBytesRead",
            "physicalStorageRequests",
            "fullDocumentReads",
            "projectedDocumentReads",
            "materializationFallbacks",
            "directoryCacheHits",
            "rangeRequests",
          ].map((key) => [key, observed?.[key] ?? null]),
        ),
      );
    }
    const usedCpu = process.cpuUsage(cpu);
    const after = storage.getMetrics();
    const afterTransportGets = transportGets,
      afterTransportBytes = transportBytes;
    const explained = await db.explain(query);
    results.push({
      name,
      access: explained.plan.access.type,
      indexes: explained.selectedIndexes,
      indexOnly: explained.plan.indexOnly ?? false,
      planningMs: {
        p50: percentile(planning, 0.5),
        p95: percentile(planning, 0.95),
        p99: percentile(planning, 0.99),
      },
      ...(optimizerPlanning.length
        ? {
            optimizerPlanningMs: {
              p50: percentile(optimizerPlanning, 0.5),
              p95: percentile(optimizerPlanning, 0.95),
              p99: percentile(optimizerPlanning, 0.99),
            },
          }
        : {}),
      executionMs: {
        p50: percentile(execution, 0.5),
        p95: percentile(execution, 0.95),
        p99: percentile(execution, 0.99),
      },
      executionPlanningMs: {
        p50: percentile(executionPlanning, 0.5),
        p95: percentile(executionPlanning, 0.95),
        p99: percentile(executionPlanning, 0.99),
      },
      cpuMicros: usedCpu.user + usedCpu.system,
      throughputPerSecond: (repeats * 1000) / execution.reduce((a, b) => a + b),
      heapDelta: process.memoryUsage().heapUsed - heapBefore,
      accountedPeakWorkingBytes: db.getMetrics().resources?.highWater?.workingBytes ?? null,
      samplesMs: execution,
      physicalSamples: physical,
      driverReads: after.reads - before.reads,
      driverPayloadBytes: after.bytesRead - before.bytesRead,
      ...(fixture
        ? {
            fixtureGetCommands: afterTransportGets - beforeTransportGets,
            fixturePhysicalBodyBytes: afterTransportBytes - beforeTransportBytes,
          }
        : {}),
    });
  }
  console.log(
    JSON.stringify(
      {
        runtime: process.version,
        driver,
        environment: { platform: platform(), cpu: cpus()[0]?.model },
        cache: `query-local; ${warmup} warmup queries`,
        size,
        repeats,
        documentBytes,
        strategy,
        analysisMs,
        analysisReads,
        analysisBytes,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await db.close();
  restore?.();
  if (directory) await rm(directory, { recursive: true, force: true });
}
