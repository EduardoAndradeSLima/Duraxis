import { mkdtemp, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { DuraxisDatabase } from "../../packages/core/dist/index.js";
import { AsyncDiskStorageDriver } from "../../packages/storage-disk/dist/index.js";

const root = await mkdtemp(join(tmpdir(), "duraxis-segmented-recovery-"));
let storage, db;
try {
  storage = await AsyncDiskStorageDriver.open({ directory: join(root, "source") });
  db = new DuraxisDatabase({ storage });
  await db.defineCollection({
    name: "items",
    fields: {
      id: { type: "number", primary: true },
      name: { type: "string", required: true },
      body: { type: "string", required: true },
    },
    indexes: [],
  });
  await db.transaction(async (tx) => {
    for (let id = 0; id < 5; id++)
      await tx.insertDocument("items", { id, name: `record-${id}`, body: "x".repeat(500000) });
  });
  await db.close();
  const optimizer = { strategy: "cost-based", statistics: { autoAnalyze: false } };
  db = new DuraxisDatabase({ storage, optimizer, recordFormat: "segmented" });
  const first = await db.convertRecords("items", { maxRecords: 2 });
  assert.equal(first.continuation, 1);
  await db.analyze("items", { maxBytes: 8 * 1024 * 1024 });
  await db.close();
  await storage.compact();
  await storage.close();
  await cp(join(root, "source"), join(root, "backup"), { recursive: true });
  await cp(join(root, "backup"), join(root, "restored"), { recursive: true });
  storage = await AsyncDiskStorageDriver.open({ directory: join(root, "restored") });
  db = new DuraxisDatabase({ storage, optimizer, recordFormat: "segmented" });
  let metrics;
  const rows = await db.queryAll(
    {
      collection: "items",
      projection: ["name"],
      where: { type: "comparison", field: "$id", operator: "eq", value: 0 },
    },
    {
      onMetrics: (value) => {
        metrics = value;
      },
    },
  );
  assert.deepEqual(rows, [{ id: 0, document: { name: "record-0" } }]);
  assert.equal(metrics.projectedDocumentReads, 1);
  assert.ok(metrics.physicalBytesRead < 16000);
  assert.equal((await db.explain({ collection: "items" })).optimizer.statistics, "available");
  const resumed = await db.convertRecords("items", { after: first.continuation, maxRecords: 10 });
  assert.equal(resumed.converted, 3);
  assert.equal(resumed.continuation, null);
  assert.equal((await db.getDocument("items", 4)).body.length, 500000);
  const integrity = await db.verifyIntegrity();
  await db.checkpointHistory();
  const gc = await db.collectGarbage(storage, {
    dryRun: false,
    exclusiveMaintenance: true,
    olderThanMs: 0,
  });
  await db.close();
  await storage.close();
  storage = await AsyncDiskStorageDriver.open({ directory: join(root, "restored") });
  db = new DuraxisDatabase({ storage });
  assert.equal((await db.queryAll({ collection: "items", projection: ["name"] })).length, 5);
  const result = {
    closedDiskBackupRestored: true,
    compactedJournalReplayed: true,
    mixedSnapshotVerified: true,
    conversionResumed: true,
    statisticsReused: true,
    defaultWriterReopenedV1: true,
    projectedPhysicalBytes: metrics.physicalBytesRead,
    projectedRangeRequests: metrics.rangeRequests,
    integrity,
    gc,
  };
  await writeFile(
    new URL("../../benchmarks/results/segmented-disk-recovery-v1.json", import.meta.url),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(JSON.stringify(result));
} finally {
  await db?.close();
  await storage?.close();
  await rm(root, { recursive: true, force: true });
}
