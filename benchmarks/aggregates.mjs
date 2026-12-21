import { performance } from "node:perf_hooks";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { DuraxisDatabase } from "../packages/core/dist/index.js";
import { MemoryStorageDriver } from "../packages/storage-memory/dist/index.js";
import { AsyncDiskStorageDriver } from "../packages/storage-disk/dist/index.js";

const sizes = (process.env.BENCH_SIZES ?? "1000,10000").split(",").map(Number);
const repeats = Number(process.env.BENCH_REPEATS ?? 3);
const driver = process.env.BENCH_DRIVER ?? "memory";
if (
  ![...sizes, repeats].every((n) => Number.isSafeInteger(n) && n > 0) ||
  sizes.some((n) => n > 1_000_000)
)
  throw new Error("Invalid benchmark sizes or repeats");
const expression = (fn, field, alias) => ({ type: "aggregate", function: fn, field, alias });
const results = [];
for (const size of sizes) {
  let directory, restore, fixture;
  let storage;
  if (driver === "memory") storage = new MemoryStorageDriver();
  else if (driver === "disk") {
    directory = await mkdtemp(join(tmpdir(), "duraxis-aggregate-"));
    storage = await AsyncDiskStorageDriver.open({ directory });
  } else if (driver === "s3-fixture") {
    const { FakeS3Transport } =
      await import("../packages/storage-s3/src/__test__/driver/fake-s3.transport.ts");
    const require = createRequire(new URL("../packages/storage-s3/package.json", import.meta.url));
    const { S3Client } = require("@aws-sdk/client-s3");
    const { S3StorageDriver } = await import("../packages/storage-s3/dist/index.js");
    fixture = new FakeS3Transport();
    const previous = S3Client.prototype.send;
    S3Client.prototype.send = (command) => fixture.send(command);
    restore = () => {
      S3Client.prototype.send = previous;
    };
    storage = new S3StorageDriver({
      bucket: "duraxis-tests",
      client: {
        region: "us-east-1",
        credentials: { accessKeyId: "test", secretAccessKey: "test" },
      },
    });
  } else
    throw new Error("Choose memory, disk or s3-fixture; this suite makes no real AWS requests");
  let gets = 0,
    operations = 0,
    bytes = 0,
    documentGets = 0;
  const wrapped = {
    capabilities: storage.capabilities,
    async get(key, options) {
      gets++;
      operations++;
      if (key.includes("/objects/")) documentGets++;
      const result = await storage.get(key, options);
      bytes += result?.data.byteLength ?? 0;
      return result;
    },
    async put(...args) {
      operations++;
      return storage.put(...args);
    },
    async delete(...args) {
      operations++;
      return storage.delete(...args);
    },
    async list(...args) {
      operations++;
      return storage.list(...args);
    },
  };
  const db = new DuraxisDatabase({
    storage: wrapped,
    resources: {
      maxQueryDurationMs: 300000,
      maxTransactionDurationMs: 300000,
      maxSnapshotLifetimeMs: 300000,
      maxResultRows: Math.max(10000, size),
    },
  });
  try {
    await db.defineCollection({
      name: "events",
      fields: {
        id: { type: "string", primary: true },
        category: { type: "string", required: true },
        amount: { type: "number", required: true },
        bucket: { type: "string", required: true },
        padding: { type: "string", required: true },
      },
      indexes: [
        {
          name: "category_amount",
          unique: false,
          fields: [
            { field: "category", order: "ASC" },
            { field: "amount", order: "DESC" },
          ],
        },
        { name: "amount", unique: false, fields: [{ field: "amount", order: "ASC" }] },
      ],
    });
    const documentBytes = Number(process.env.BENCH_DOCUMENT_BYTES ?? 256);
    for (let start = 0; start < size; start += 1000)
      await db.transaction(async (tx) => {
        for (let i = start; i < Math.min(size, start + 1000); i++)
          await tx.upsertDocument("events", {
            id: String(i).padStart(8, "0"),
            category: `group-${i % 10}`,
            bucket: `group-${i % 10}`,
            amount: i % 1000,
            padding: "x".repeat(documentBytes),
          });
      });
    const aggregate = (select, groupBy, extra = {}) => ({
      collection: "events",
      relational: { select, ...(groupBy ? { groupBy } : {}) },
      ...extra,
    });
    const grouped = (field) =>
      aggregate(
        [
          { type: "field", field, alias: "group" },
          expression("count", "*", "count"),
          expression("sum", "amount", "sum"),
        ],
        [field],
      );
    const workloads = [
      [
        "application-group",
        async () => {
          const groups = new Map();
          for await (const row of db.query({ collection: "events" })) {
            const key = row.document.category;
            const state = groups.get(key) ?? { count: 0, sum: 0 };
            state.count++;
            state.sum += row.document.amount;
            groups.set(key, state);
          }
          return groups.size;
        },
      ],
      ["native-document-hash", grouped("bucket")],
      ["native-index-only-streaming", grouped("category")],
      [
        "native-high-cardinality-hash",
        aggregate(
          [
            { type: "field", field: "$id", alias: "group" },
            { type: "field", field: "category", alias: "category" },
            expression("count", "*", "count"),
          ],
          ["$id", "category"],
        ),
      ],
      ["native-count", aggregate([expression("count", "*", "count")])],
      ["native-min", aggregate([expression("min", "amount", "min")])],
      ["native-max", aggregate([expression("max", "amount", "max")])],
      [
        "native-top-k",
        { ...grouped("category"), orderBy: [{ field: "sum", direction: "DESC" }], limit: 3 },
      ],
      [
        "native-selective",
        {
          ...grouped("category"),
          where: { type: "comparison", field: "category", operator: "eq", value: "group-3" },
        },
      ],
      ["native-overlay", grouped("category")],
    ];
    if (
      process.env.BENCH_WORKLOAD &&
      !workloads.some(([name]) => name === process.env.BENCH_WORKLOAD)
    )
      throw new Error("Unknown aggregate benchmark workload");
    for (const [name, query] of workloads) {
      if (process.env.BENCH_WORKLOAD && process.env.BENCH_WORKLOAD !== name) continue;
      const explanation = typeof query === "function" ? undefined : await db.explain(query);
      if (name.includes("-hash") && explanation?.aggregationStrategy !== "hash")
        throw new Error("Hash benchmark did not select hash aggregation");
      if (
        name === "native-index-only-streaming" &&
        (!explanation?.indexOnly || explanation.aggregationStrategy !== "streaming")
      )
        throw new Error("Streaming benchmark did not select a covering streaming plan");
      const samples = [];
      for (let iteration = 0; iteration < repeats; iteration++) {
        gets = operations = bytes = documentGets = 0;
        if (fixture) {
          fixture.calls.length = 0;
          fixture.bodies.length = 0;
        }
        global.gc?.();
        const initial = process.memoryUsage();
        const cpu = process.cpuUsage();
        const start = performance.now();
        let firstResultMs,
          metrics,
          count = 0,
          peakHeap = initial.heapUsed,
          peakRss = initial.rss;
        const consume = async (source) => {
          for await (const row of source) {
            void row;
            if (firstResultMs === undefined) firstResultMs = performance.now() - start;
            count++;
            if (count % 64 === 0) {
              const m = process.memoryUsage();
              peakHeap = Math.max(peakHeap, m.heapUsed);
              peakRss = Math.max(peakRss, m.rss);
            }
          }
        };
        if (typeof query === "function") {
          count = await query();
          firstResultMs = performance.now() - start;
        } else if (name === "native-overlay")
          await db.transaction(async (tx) => {
            await tx.upsertDocument("events", {
              id: "overlay",
              category: "group-3",
              bucket: "group-3",
              amount: 5,
              padding: "",
            });
            await consume(
              tx.aggregate(query, {
                onMetrics: (m) => {
                  metrics = m;
                },
              }),
            );
            await tx.deleteDocument("events", "overlay");
          });
        else
          await consume(
            db.aggregate(query, {
              onMetrics: (m) => {
                metrics = m;
              },
            }),
          );
        const durationMs = performance.now() - start;
        const used = process.cpuUsage(cpu);
        const final = process.memoryUsage();
        samples.push({
          iteration,
          cacheCondition:
            iteration === 0
              ? "first query for workload; OS cache not flushed"
              : "repeated; OS cache not flushed",
          durationMs,
          firstResultMs,
          resultRows: count,
          gets,
          documentGets,
          storageOperations: operations,
          storageBytes: bytes,
          cpuMicros: used.user + used.system,
          sampledPeakHeapBytes: Math.max(peakHeap, final.heapUsed),
          sampledPeakRssBytes: Math.max(peakRss, final.rss),
          accountedPeakWorkingBytes: metrics?.peakWorkingBytes,
          indexPagesVisited: metrics?.nodesVisited,
          metrics,
        });
      }
      const sorted = samples.map((s) => s.durationMs).sort((a, b) => a - b);
      const percentile = (p) =>
        sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
      const report = {
        driver,
        transport: driver === "s3-fixture" ? "in-process SDK fixture; no network/AWS" : "local",
        size,
        documentBytes,
        workload: name,
        repeats,
        p50Ms: percentile(0.5),
        p95Ms: percentile(0.95),
        p99Ms: percentile(0.99),
        throughputRowsPerSecond: size / (percentile(0.5) / 1000),
        explain: explanation
          ? {
              aggregationStrategy: explanation.aggregationStrategy,
              indexOnly: explanation.indexOnly,
              operators: explanation.operators,
            }
          : undefined,
        samples,
      };
      results.push(report);
      console.log(JSON.stringify(report));
    }
  } finally {
    await db.close();
    await storage.close?.();
    restore?.();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
