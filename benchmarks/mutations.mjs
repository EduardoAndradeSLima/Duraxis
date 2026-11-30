import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { DuraxisDatabase, TransactionConcurrency } from "../packages/core/dist/index.js";
import { MemoryStorageDriver } from "../packages/storage-memory/dist/index.js";
import { Column, Entity, Index, PrimaryColumn, DuraxisORM } from "../packages/orm/dist/index.js";

const size = Number(process.env.BENCH_SIZE ?? 10000);
const repeats = Number(process.env.BENCH_REPEATS ?? 10);
if (![size, repeats].every((value) => Number.isSafeInteger(value) && value > 0))
  throw new Error("Invalid benchmark parameters");
const driver = process.env.BENCH_DRIVER ?? "memory";
const memoryOptions =
  size > 10000
    ? {
        maxEntries: Math.max(100000, size * 4),
        maxStoredBytes: Math.max(256 * 1024 * 1024, size * 2048),
      }
    : {};
let storage;
if (driver === "s3") {
  if (process.env.DURAXIS_S3_INTEGRATION !== "1" || !process.env.DURAXIS_S3_TEST_BUCKET)
    throw new Error("Explicit S3 integration opt-in and bucket required");
  const { S3StorageDriver } = await import("../packages/storage-s3/dist/index.js");
  storage = new S3StorageDriver({
    bucket: process.env.DURAXIS_S3_TEST_BUCKET,
    prefix: `duraxis-mutation-benchmark/${randomUUID()}`,
    client: { region: process.env.DURAXIS_S3_TEST_REGION ?? "us-east-1" },
  });
} else if (driver === "memory") storage = new MemoryStorageDriver(memoryOptions);
else throw new Error("Supported benchmark drivers: memory, s3");
class Item {}
PrimaryColumn({ type: "number" })(Item.prototype, "id");
Column({ type: "string", unique: true })(Item.prototype, "email");
Column({ type: "number" })(Item.prototype, "group");
Column({ type: "number" })(Item.prototype, "value");
Index()(Item.prototype, "group");
Index("group_value", [
  { property: "group", order: "ASC" },
  { property: "value", order: "DESC" },
])(Item);
Entity("benchmark_items")(Item);
let db = new DuraxisDatabase({ storage });
let orm = new DuraxisORM({ database: db, entities: [Item], schema: { mode: "create" } });
await orm.initialize();
let repo = orm.getRepository(Item);
const record = (id) => ({ id, email: `${id}@bench`, group: Math.floor(id / 100), value: 0 });
for (let offset = 0; offset < size; offset += 1000)
  await orm.transaction(async (manager) => {
    const target = manager.getRepository(Item);
    for (let id = offset; id < Math.min(size, offset + 1000); id++) await target.insert(record(id));
  });
// Each memory sample starts from the same immutable storage image. This avoids
// accumulating benchmark-only commit history across independent measurements.
const seedObjects = [];
if (driver === "memory")
  for await (const entry of storage.iterate("")) {
    const object = await storage.get(entry.key);
    if (!object) throw new Error("Missing seed object");
    seedObjects.push([entry.key, object.data]);
  }
async function resetMemorySample() {
  await orm.close();
  await db.close({ closeStorage: true });
  storage = new MemoryStorageDriver(memoryOptions);
  for (const [key, data] of seedObjects) {
    const result = await storage.put(key, data, { condition: { type: "if-absent" } });
    if (!result.success) throw new Error("Seed copy conflict");
  }
  db = new DuraxisDatabase({ storage });
  orm = new DuraxisORM({ database: db, entities: [Item], schema: { mode: "validate" } });
  await orm.initialize();
  repo = orm.getRepository(Item);
}
const all = (count) => Array.from({ length: Math.min(count, size) }, (_, id) => id);
const workloads = [
  { name: "single-primary-update", ids: all(1) },
  { name: "single-unique-delete", ids: all(1), remove: true, where: { email: "0@bench" } },
  { name: "update-100-ids", ids: all(100) },
  { name: "delete-1000-ids", ids: all(1000), remove: true },
  { name: "secondary-update", ids: all(100), where: { group: 0 } },
  { name: "composite-delete", ids: all(100), remove: true, where: { group: 0, value: { gte: 0 } } },
  { name: "heterogeneous-update", ids: all(100), heterogeneous: true },
  { name: "async-stream-update", ids: all(Math.min(2000, size)), stream: true },
  { name: "concurrent-optimistic", ids: all(8), concurrent: TransactionConcurrency.OPTIMISTIC },
  {
    name: "concurrent-pessimistic",
    ids: all(8),
    concurrent: TransactionConcurrency.PESSIMISTIC_WRITE,
  },
];
const delta = (after, before) =>
  Object.fromEntries(
    Object.keys(after)
      .filter((key) => typeof after[key] === "number")
      .map((key) => [key, after[key] - (before[key] ?? 0)]),
  );
const quantile = (values, q) =>
  values[Math.min(values.length - 1, Math.ceil(values.length * q) - 1)];
console.log(
  JSON.stringify({
    driver,
    size,
    repeats,
    node: process.version,
    memorySamplingMs: 5,
    liveS3ObjectsRetained: driver === "s3",
  }),
);
try {
  for (const workload of workloads.filter(
    (workload) => !process.env.BENCH_WORKLOAD || workload.name === process.env.BENCH_WORKLOAD,
  ))
    for (const mode of (workload.concurrent
      ? ["native"]
      : ["native", "separate-transactions", "shared-transaction"]
    ).filter((mode) => !process.env.BENCH_MODE || mode === process.env.BENCH_MODE)) {
      const latencies = [];
      let affected = 0,
        failures = 0;
      let peakHeap = process.memoryUsage().heapUsed,
        peakRss = process.memoryUsage().rss;
      const sample = () => {
        const memory = process.memoryUsage();
        peakHeap = Math.max(peakHeap, memory.heapUsed);
        peakRss = Math.max(peakRss, memory.rss);
      };
      const timer = setInterval(sample, 5);
      // Reset and restoration are excluded from workload timing and counter deltas.
      let storageCounts = {},
        mutationCounts = {},
        concurrencyCounts = {},
        commits = 0;
      const add = (target, values) => {
        for (const [key, value] of Object.entries(values)) target[key] = (target[key] ?? 0) + value;
      };
      try {
        for (let iteration = 0; iteration < repeats; iteration++) {
          if (driver === "memory") await resetMemorySample();
          const baseline = db.getMetrics(),
            started = performance.now();
          const patch = { value: iteration + 1 };
          if (workload.concurrent) {
            const results = await Promise.allSettled(
              workload.ids.map((id) =>
                orm.transaction((manager) => manager.getRepository(Item).updateByIds([id], patch), {
                  concurrency: workload.concurrent,
                }),
              ),
            );
            failures += results.filter((result) => result.status === "rejected").length;
            affected += results.filter((result) => result.status === "fulfilled").length;
          } else if (mode === "native") {
            let result;
            if (workload.where)
              result = workload.remove
                ? await repo.deleteMany(workload.where)
                : await repo.updateMany(workload.where, patch);
            else if (workload.heterogeneous || workload.stream) {
              async function* operations() {
                for (const id of workload.ids) yield { id, changes: { value: iteration + 1 + id } };
              }
              result = await repo.updateBatch(
                operations(),
                workload.stream ? { mode: "chunked", batchSize: 256 } : {},
              );
            } else
              result = workload.remove
                ? await repo.deleteByIds(workload.ids)
                : await repo.updateByIds(workload.ids, patch);
            affected += result.matchedCount;
          } else {
            const execute = async (target) => {
              for (const id of workload.ids) {
                if (workload.remove) await target.delete(id);
                else
                  await target.update(
                    id,
                    workload.heterogeneous || workload.stream
                      ? { value: iteration + 1 + id }
                      : patch,
                  );
                affected++;
              }
            };
            if (mode === "shared-transaction")
              await orm.transaction((manager) => execute(manager.getRepository(Item)));
            else await execute(repo);
          }
          latencies.push(performance.now() - started);
          sample();
          const current = db.getMetrics();
          add(storageCounts, delta(current.storage ?? {}, baseline.storage ?? {}));
          add(mutationCounts, delta(current.mutations, baseline.mutations));
          add(concurrencyCounts, delta(current.concurrency, baseline.concurrency));
          commits += current.transactionsCommitted - baseline.transactionsCommitted;
          if (driver === "memory") continue;
          if (workload.remove)
            await orm.transaction(async (manager) => {
              for (const id of workload.ids) await manager.getRepository(Item).insert(record(id));
            });
          else
            await orm.transaction((manager) =>
              manager.getRepository(Item).updateByIds(workload.ids, { value: 0 }),
            );
        }
      } finally {
        clearInterval(timer);
      }
      latencies.sort((a, b) => a - b);
      const totalMs = latencies.reduce((a, b) => a + b, 0);
      console.log(
        JSON.stringify({
          workload: workload.name,
          mode,
          operations: affected,
          failures,
          throughputRecordsPerSecond: (affected / totalMs) * 1000,
          p50Ms: quantile(latencies, 0.5),
          p95Ms: quantile(latencies, 0.95),
          p99Ms: quantile(latencies, 0.99),
          sampledPeakHeapBytes: peakHeap,
          sampledPeakRssBytes: peakRss,
          successfulCommits: commits,
          storage: storageCounts,
          mutations: mutationCounts,
          concurrency: concurrencyCounts,
        }),
      );
    }
} finally {
  await orm.close();
  await db.close({ closeStorage: true });
}
