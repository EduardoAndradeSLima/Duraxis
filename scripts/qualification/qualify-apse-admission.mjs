// After pnpm build. Historical Core is supplied explicitly, never substituted.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DuraxisDatabase } from "../../packages/core/dist/index.js";
import { MemoryStorageDriver } from "../../packages/storage-memory/dist/index.js";

if (!process.env.APSE_HISTORICAL_CORE_PATH)
  throw Error("Set APSE_HISTORICAL_CORE_PATH to a built historical Core ESM module");
const historical = await import(pathToFileURL(resolve(process.env.APSE_HISTORICAL_CORE_PATH)).href);
const schema = {
  name: "rows",
  fields: { id: { type: "number", primary: true }, value: { type: "string" } },
  indexes: [],
};
const storage = new MemoryStorageDriver(),
  adaptive = new DuraxisDatabase({ storage, physicalStorage: { strategy: "adaptive" } });
await adaptive.defineCollection(schema);
await adaptive.transaction((tx) => tx.insertDocument("rows", { id: 1, value: "protected" }));
await adaptive.close();
const before = storage.getMetrics().writes,
  older = new historical.DuraxisDatabase({ storage });
try {
  await assert.rejects(older.defineCollection({ ...schema, name: "forbidden" }));
} finally {
  await older.close();
}
assert.equal(
  storage.getMetrics().writes,
  before,
  "Historical runtime wrote into an existing APSE namespace",
);
// Hold APSE's initial observation open while historical Core publishes first.
{
  const shared = new MemoryStorageDriver(),
    get = shared.get.bind(shared);
  let release, entered;
  const gate = new Promise((resolve) => {
      release = resolve;
    }),
    ready = new Promise((resolve) => {
      entered = resolve;
    });
  let first = true;
  shared.get = async (key, options) => {
    const result = await get(key, options);
    if (first && key.endsWith("/manifest")) {
      first = false;
      entered();
      await gate;
    }
    return result;
  };
  const next = new DuraxisDatabase({ storage: shared, physicalStorage: { strategy: "adaptive" } }),
    old = new historical.DuraxisDatabase({ storage: shared });
  const pending = next.defineCollection(schema),
    rejected = assert.rejects(pending);
  try {
    await ready;
    await old.defineCollection(schema);
    release();
    await rejected;
    await old.verifyIntegrity();
  } finally {
    release();
    await old.close();
    await next.close();
  }
}
for (let trial = 0; trial < 10; trial++) {
  const shared = new MemoryStorageDriver(),
    old = new historical.DuraxisDatabase({ storage: shared }),
    next = new DuraxisDatabase({ storage: shared, physicalStorage: { strategy: "adaptive" } });
  try {
    const outcomes = await Promise.allSettled(
      trial % 2
        ? [old.defineCollection(schema), next.defineCollection(schema)]
        : [next.defineCollection(schema), old.defineCollection(schema)],
    );
    assert.equal(
      outcomes.filter((value) => value.status === "fulfilled").length,
      1,
      "Exactly one engine must initialize",
    );
    const head = await shared.get("__duraxis/v1/manifest"),
      winnerAdaptive = Buffer.from(head.data.subarray(0, 4)).toString() === "DBH1";
    await (winnerAdaptive ? next : old).verifyIntegrity();
    const writes = shared.getMetrics().writes;
    await assert.rejects(
      (winnerAdaptive ? old : next).defineCollection({ ...schema, name: "forbidden" }),
    );
    assert.equal(
      shared.getMetrics().writes,
      writes,
      "Incompatible runtime mutated the admitted namespace",
    );
  } finally {
    await old.close();
    await next.close();
  }
}
process.stdout.write(
  "Historical admission: existing APSE namespace protected; 10 initialization races have one verified winner and reject later incompatible writes.\n",
);
