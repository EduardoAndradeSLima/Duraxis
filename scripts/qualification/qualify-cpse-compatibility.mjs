// Run after pnpm build. Supply a built, pinned pre-refactoring Core ESM module.
// This qualification uses sequential owners, never concurrent writers.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { assertRuntimeExportsCompatible } from "./cpse-public-api-policy.mjs";
import * as current from "../../packages/core/dist/index.js";
import { MemoryStorageDriver } from "../../packages/storage-memory/dist/index.js";
import { AsyncDiskStorageDriver } from "../../packages/storage-disk/dist/index.js";
import { S3StorageDriver } from "../../packages/storage-s3/dist/index.js";
import {
  FakeS3Transport,
  testOptions,
} from "../../packages/storage-s3/src/__test__/driver/fake-s3.transport.ts";

if (!process.env.CPSE_BASELINE_CORE_PATH)
  throw Error("Set CPSE_BASELINE_CORE_PATH to the pinned baseline ESM module");
const baseline = await import(pathToFileURL(resolve(process.env.CPSE_BASELINE_CORE_PATH)).href);
assertRuntimeExportsCompatible(Object.keys(baseline), Object.keys(current));
const requireS3 = createRequire(new URL("../../packages/storage-s3/package.json", import.meta.url));
const { S3Client } = requireS3("@aws-sdk/client-s3");
const originalSend = S3Client.prototype.send;
const directory = await mkdtemp(join(tmpdir(), "duraxis-cpse-"));
const schema = {
  name: "rows",
  fields: {
    id: { type: "number", primary: true },
    name: { type: "string" },
    payload: { type: "json", nullable: true },
  },
  indexes: [{ name: "name", field: "name", unique: true }],
};
try {
  for (const backend of ["memory", "disk", "s3-test-transport"]) {
    for (const format of ["json", "mixed"]) {
      const memory = new MemoryStorageDriver(),
        service = new FakeS3Transport();
      S3Client.prototype.send = async function (command) {
        return service.send(command);
      };
      const open = () =>
        backend === "memory"
          ? memory
          : backend === "disk"
            ? AsyncDiskStorageDriver.open({ directory: join(directory, format) })
            : new S3StorageDriver(testOptions);
      let db;
      let transactionId;
      const options = {
        optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } },
      };
      try {
        db = new baseline.DuraxisDatabase({ ...options, storage: await open() });
        await db.defineCollection(schema);
        await db.transaction(async (tx) => {
          transactionId = tx.id;
          for (let id = 0; id < 36; id++)
            await tx.insertDocument("rows", {
              id,
              name: `row-${id}`,
              payload: id % 2 ? { nested: [null, true, id], body: "x".repeat(2048) } : null,
            });
        });
        await db.close({ closeStorage: true });
        if (format === "mixed") {
          db = new baseline.DuraxisDatabase({
            ...options,
            storage: await open(),
            recordFormat: "segmented",
          });
          await db.transaction((tx) =>
            tx.updateDocument("rows", 1, { name: "baseline-segmented" }),
          );
          await db.close({ closeStorage: true });
        }
        db = new current.DuraxisDatabase({
          ...options,
          storage: await open(),
          recordFormat: format === "mixed" ? "segmented" : "json",
        });
        assert.equal((await db.queryAll({ collection: "rows" })).length, 36);
        assert.equal(await db.getCommitStatus(transactionId), "committed");
        await db.verifyIntegrity();
        await db.addIndex("rows", {
          name: "name_reverse",
          fields: [{ field: "name", order: "DESC" }],
          unique: false,
        });
        await db.transaction((tx) => tx.updateDocument("rows", 1, { name: "cpse-updated" }));
        await assert.rejects(
          db.transaction(async (tx) => {
            await tx.updateDocument("rows", 1, { name: "rolled-back" });
            throw Error("rollback");
          }),
          /rollback/,
        );
        if (format === "mixed") await db.convertRecords("rows", { maxRecords: 3 });
        await db.verifyIntegrity();

        await db.close({ closeStorage: true });
        db = new baseline.DuraxisDatabase({ ...options, storage: await open() });
        assert.equal((await db.getDocument("rows", 1)).name, "cpse-updated");
        assert.equal(
          (
            await db.queryAll({
              collection: "rows",
              orderBy: [{ field: "name", direction: "DESC" }],
            })
          ).length,
          36,
        );
        await db.verifyIntegrity();
        await db.transaction((tx) => tx.updateDocument("rows", 2, { name: "baseline-updated" }));
        await db.close({ closeStorage: true });
        db = new current.DuraxisDatabase({ ...options, storage: await open() });
        assert.equal((await db.getDocument("rows", 2)).name, "baseline-updated");
        await db.verifyIntegrity();
        assert.ok(await db.verifyHistory());
        await db.close({ closeStorage: true });
        console.log(`PASS ${backend} ${format}: baseline -> CPSE -> baseline -> CPSE`);
      } finally {
        await db?.close({ closeStorage: true });
      }
    }
  }
  // Exercise the original public node-store namespace constructor and >64 KiB pages.
  const largeStorage = new MemoryStorageDriver(),
    keys = { namespace: "large-pages" };
  const key = new Uint8Array([1]),
    value = new Uint8Array(80 * 1024).fill(7);
  const oldNodes = new baseline.BPlusTreeNodeStore(largeStorage, keys),
    newNodes = new current.BPlusTreeNodeStore(largeStorage, keys);
  const oldTree = new baseline.BPlusTree(oldNodes, { maxNodeBytes: 1024 * 1024 }),
    newTree = new current.BPlusTree(newNodes, { maxNodeBytes: 1024 * 1024 });
  let largeRoot = await oldTree.batch(null, [{ type: "put", key, value }]);
  assert.deepEqual(await newTree.get(largeRoot, key), value);
  const updated = value.slice();
  updated[0] = 8;
  largeRoot = await newTree.batch(largeRoot, [{ type: "put", key, value: updated }]);
  assert.deepEqual(await oldTree.get(largeRoot, key), updated);
  for (const runtime of [baseline, current])
    await assert.rejects(
      new runtime.BPlusTree(new runtime.BPlusTreeNodeStore(largeStorage, keys)).batch(null, [
        { type: "put", key, value },
      ]),
    );
  console.log(
    "PASS >64 KiB pages: baseline -> CPSE -> baseline; 1 MiB overrides and historical defaults",
  );
} finally {
  S3Client.prototype.send = originalSend;
  // directory is the exact temporary root created above, never a user-provided path.
  await rm(directory, { recursive: true, force: true });
}
