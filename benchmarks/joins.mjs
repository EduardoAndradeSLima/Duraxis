import { performance } from "node:perf_hooks";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { DuraxisDatabase } from "../packages/core/dist/index.js";
import { MemoryStorageDriver } from "../packages/storage-memory/dist/index.js";
import {
  Column,
  PrimaryColumn,
  Entity,
  ManyToOne,
  OneToMany,
  OneToOne,
  ManyToMany,
  JoinTable,
  DuraxisORM,
  MetadataRegistry,
} from "../packages/orm/dist/index.js";
import { RelationLoader } from "./legacy-relation-loader.mjs";

const size = Number(process.env.BENCH_SIZE ?? 32);
const fanout = Number(process.env.BENCH_FANOUT ?? 4);
const tagFanout = Number(process.env.BENCH_TAG_FANOUT ?? 1);
const repeats = Number(process.env.BENCH_REPEATS ?? 5);
const batches = (process.env.BENCH_BATCHES ?? "16,64,256").split(",").map(Number);
if (
  ![size, fanout, tagFanout, repeats, ...batches].every((n) => Number.isSafeInteger(n) && n > 0) ||
  tagFanout > size
)
  throw new Error("Invalid benchmark settings");
const driver = process.env.BENCH_DRIVER ?? "memory";
let raw,
  directory,
  s3Requests = 0;
if (driver === "memory") raw = new MemoryStorageDriver();
else if (driver === "disk") {
  const { AsyncDiskStorageDriver } = await import("../packages/storage-disk/dist/index.js");
  directory = await mkdtemp(join(tmpdir(), "duraxis-join-benchmark-"));
  raw = await AsyncDiskStorageDriver.open({ directory });
} else if (driver === "s3") {
  if (process.env.DURAXIS_S3_INTEGRATION !== "1" || !process.env.DURAXIS_S3_TEST_BUCKET)
    throw new Error("S3 opt-in and test bucket required");
  const { S3StorageDriver } = await import("../packages/storage-s3/dist/index.js");
  const requireS3 = createRequire(resolve("packages/storage-s3/package.json"));
  const requireSDK = createRequire(requireS3.resolve("@aws-sdk/client-s3"));
  const { NodeHttpHandler } = requireSDK("@smithy/node-http-handler");
  const handler = new NodeHttpHandler();
  raw = new S3StorageDriver({
    bucket: process.env.DURAXIS_S3_TEST_BUCKET,
    prefix: `duraxis-join-benchmark/${randomUUID()}`,
    client: {
      region: process.env.DURAXIS_S3_TEST_REGION ?? "us-east-1",
      ...(process.env.DURAXIS_S3_TEST_ENDPOINT
        ? {
            endpoint: process.env.DURAXIS_S3_TEST_ENDPOINT,
            forcePathStyle: process.env.DURAXIS_S3_TEST_PATH_STYLE === "1",
          }
        : {}),
      requestHandler: {
        handle(request, options) {
          s3Requests++;
          return handler.handle(request, options);
        },
        destroy() {
          handler.destroy();
        },
      },
    },
  });
} else throw new Error("Choose memory, disk or s3");

let counters = {};
const clear = () => {
  counters = {
    reads: 0,
    writes: 0,
    lists: 0,
    deletes: 0,
    bytesRead: 0,
    bytesWritten: 0,
    indexPageReads: 0,
  };
  s3Requests = 0;
};
clear();
const storage = new Proxy(raw, {
  get(target, property) {
    if (property === "get")
      return async (key, options) => {
        counters.reads++;
        if (key.includes("/indexes/nodes/")) counters.indexPageReads++;
        const object = await target.get(key, options);
        counters.bytesRead += object?.data.byteLength ?? 0;
        return object;
      };
    if (property === "put")
      return async (key, bytes, options) => {
        counters.writes++;
        counters.bytesWritten += bytes.byteLength;
        return target.put(key, bytes, options);
      };
    if (property === "list")
      return async (...args) => {
        counters.lists++;
        return target.list(...args);
      };
    if (property === "delete")
      return async (...args) => {
        counters.deletes++;
        return target.delete(...args);
      };
    const value = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  },
});

class Parent {}
class Child {}
class Profile {}
class Tag {}
for (const [entity, name] of [
  [Parent, "bench_parents"],
  [Child, "bench_children"],
  [Profile, "bench_profiles"],
  [Tag, "bench_tags"],
]) {
  PrimaryColumn({ type: "number" })(entity.prototype, "id");
  Entity(name)(entity);
}
Column({ type: "string" })(Parent.prototype, "name");
Column({ type: "number" })(Child.prototype, "parentId");
Column({ type: "number" })(Profile.prototype, "parentId");
ManyToOne(() => Parent, { foreignKey: "parentId" })(Child.prototype, "parent");
OneToMany(
  () => Child,
  (child) => child.parent,
)(Parent.prototype, "children");
OneToOne(() => Parent, { foreignKey: "parentId" })(Profile.prototype, "parent");
OneToOne(
  () => Profile,
  (profile) => profile.parent,
)(Parent.prototype, "profile");
ManyToMany(
  () => Tag,
  (tag) => tag.children,
)(Child.prototype, "tags");
JoinTable({ name: "bench_child_tags", joinColumn: "childId", inverseJoinColumn: "tagId" })(
  Child.prototype,
  "tags",
);
ManyToMany(
  () => Child,
  (child) => child.tags,
)(Tag.prototype, "children");
const classes = [Parent, Child, Profile, Tag];
const registry = new MetadataRegistry(classes).finalize();
let db, orm;
async function open(mode = "validate") {
  db = new DuraxisDatabase({
    storage,
    resources: { maxQueryDurationMs: 300000, maxQueryWorkingBytes: 128 * 1024 * 1024 },
  });
  orm = new DuraxisORM({ database: db, entities: classes, schema: { mode } });
  await orm.initialize();
}
await open("create");
await orm.transaction(async (manager) => {
  for (let id = 0; id < size; id++) {
    await manager.getRepository(Parent).insert({ id, name: `parent${id}` });
    await manager.getRepository(Profile).insert({ id, parentId: id });
    await manager.getRepository(Tag).insert({ id });
  }
  for (let id = 0; id < size; id++) {
    for (let child = 0; child < fanout; child++) {
      const childId = id * fanout + child;
      await manager.getRepository(Child).insert({ id: childId, parentId: id });
      for (let tag = 0; tag < tagFanout; tag++)
        await manager
          .getRepository(Child)
          .relations("tags")
          .add(childId, (id + tag) % size);
    }
  }
});
const workloads = [
  { name: "one-to-one", entity: Parent, relations: { profile: true } },
  { name: "one-to-many", entity: Parent, relations: { children: true } },
  { name: "many-to-many", entity: Child, relations: { tags: true } },
  { name: "nested", entity: Parent, relations: { children: { parent: true } } },
  { name: "multiple", entity: Parent, relations: { children: true, profile: true } },
  { name: "repeated-keys", entity: Child, relations: { parent: true } },
  { name: "distinct-keys", entity: Profile, relations: { parent: true } },
].filter(
  (workload) =>
    !process.env.BENCH_WORKLOAD || process.env.BENCH_WORKLOAD.split(",").includes(workload.name),
);

// Intentionally N+1 indexed baseline. No unbounded concurrency.
async function individual(metadata, entities, requested) {
  for (const entity of entities)
    for (const [property, nested] of Object.entries(requested)) {
      const relation = metadata.relationForProperty(property),
        target = registry.get(relation.target),
        repo = orm.getRepository(target.entity);
      let related;
      if (relation.kind === "many-to-one" || (relation.kind === "one-to-one" && relation.owner)) {
        const id = entity[relation.foreignKeyProperty];
        const value = id == null ? null : await repo.findById(id);
        related = value ? [value] : [];
      } else if (relation.kind === "many-to-many") {
        const table = relation.joinTable,
          local = relation.owner ? table.ownerField : table.inverseField,
          remote = relation.owner ? table.inverseField : table.ownerField;
        const junctions = await db.queryAll({
          collection: table.name,
          where: {
            type: "comparison",
            field: local,
            operator: "eq",
            value: entity[metadata.primaryKey],
          },
        });
        related = [];
        for (const row of junctions) {
          const value = await repo.findById(row.document[remote]);
          if (value) related.push(value);
        }
      } else {
        const inverse = target.relationForProperty(relation.inverseProperty);
        related = await repo.find({
          where: { [inverse.foreignKeyProperty]: entity[metadata.primaryKey] },
        });
      }
      entity[property] =
        relation.kind === "one-to-many" || relation.kind === "many-to-many"
          ? related
          : (related[0] ?? null);
      if (nested !== true) await individual(target, related, nested);
    }
  return entities;
}
function shape(entities, relations) {
  return entities
    .map((entity) => [
      entity.id,
      ...Object.entries(relations).map(([property, nested]) => {
        const values =
          entity[property] == null
            ? []
            : Array.isArray(entity[property])
              ? entity[property]
              : [entity[property]];
        return nested === true
          ? values.map((value) => value.id).sort((a, b) => a - b)
          : shape(values, nested);
      }),
    ])
    .sort((a, b) => a[0] - b[0]);
}
function builder(workload, batchSize) {
  let qb = orm
    .getRepository(workload.entity)
    .createQueryBuilder("root")
    .withJoinOptions({ batchSize });
  let alias = 0;
  const visit = (relations, source) => {
    for (const [property, nested] of Object.entries(relations)) {
      const target = `a${alias++}`;
      qb = qb.leftJoinAndSelect(`${source}.${property}`, target);
      if (nested !== true) visit(nested, target);
    }
  };
  visit(workload.relations, "root");
  return qb;
}
const quantile = (values, q) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(values.length * q) - 1)];
console.log(
  JSON.stringify({
    driver,
    size,
    fanout,
    tagFanout,
    repeats,
    batches,
    node: process.version,
    cacheDefinition:
      "cold reopens engine; warm reuses engine. Query page caches are always query-local. OS and S3 server caches are uncontrolled.",
    legacyDefinition: "frozen pre-change RelationLoader algorithm on current Core",
    liveS3ObjectsRetained: driver === "s3",
  }),
);
try {
  for (const workload of workloads)
    for (const selective of [false, true])
      for (const cache of ["cold", "warm"]) {
        let expected;
        for (const [strategy, batchSize] of [
          ["legacy-loader", 64],
          ["individual", 1],
          ...batches.map((batch) => ["batched-index-join", batch]),
        ]) {
          const samples = [];
          for (let repeat = 0; repeat < repeats; repeat++) {
            if (cache === "cold") {
              await orm.close();
              await db.close();
              await open();
            }
            const execute = async () => {
              if (strategy === "batched-index-join") {
                let qb = builder(workload, batchSize);
                if (selective) qb = qb.where("root.id", "eq", 0);
                return qb.getMany();
              }
              const metadata = registry.get(workload.entity),
                roots = await orm
                  .getRepository(workload.entity)
                  .find(selective ? { where: { id: 0 } } : {});
              return strategy === "individual"
                ? individual(metadata, roots, workload.relations)
                : new RelationLoader(metadata, { database: db, registry, assertUsable() {} }).load(
                    roots,
                    workload.relations,
                  );
            };
            // Warm one equivalent query before the measured operation.
            if (cache === "warm") await execute();
            global.gc?.();
            clear();
            const queries = db.getMetrics().queries,
              cpu = process.cpuUsage(),
              start = performance.now();
            let peakRss = process.memoryUsage().rss,
              peakHeap = process.memoryUsage().heapUsed;
            const sampleMemory = () => {
              const memory = process.memoryUsage();
              peakRss = Math.max(peakRss, memory.rss);
              peakHeap = Math.max(peakHeap, memory.heapUsed);
            };
            const timer = setInterval(sampleMemory, 5);
            let rows;
            try {
              rows = await execute();
            } finally {
              sampleMemory();
              clearInterval(timer);
            }
            const latencyMs = performance.now() - start,
              used = process.cpuUsage(cpu),
              actual = JSON.stringify(shape(rows, workload.relations));
            expected ??= actual;
            if (actual !== expected)
              throw new Error(`Incorrect benchmark results: ${workload.name}/${strategy}`);
            samples.push({
              latencyMs,
              roots: rows.length,
              cpuUserUs: used.user,
              cpuSystemUs: used.system,
              peakRss,
              peakHeap,
              ...counters,
              queries: db.getMetrics().queries - queries,
              s3Requests: driver === "s3" ? s3Requests : null,
            });
          }
          const latencies = samples.map((sample) => sample.latencyMs);
          console.log(
            JSON.stringify({
              workload: workload.name,
              selective,
              cache,
              strategy,
              batchSize,
              p50: quantile(latencies, 0.5),
              p95: quantile(latencies, 0.95),
              p99: quantile(latencies, 0.99),
              throughputRootsPerSecond:
                (samples.reduce((n, s) => n + s.roots, 0) /
                  samples.reduce((n, s) => n + s.latencyMs, 0)) *
                1000,
              samples,
            }),
          );
        }
      }
} finally {
  await orm.close();
  await db.close({ closeStorage: true });
  if (directory) await rm(directory, { recursive: true, force: true });
}
