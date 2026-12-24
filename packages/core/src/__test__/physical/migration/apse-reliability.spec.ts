import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase } from "../../../database/duraxis-database.js";
import { CommitOutcomeUnknownError } from "../../../errors/commit-outcome-unknown.error.js";
import { createAdaptiveReferences } from "../../../physical/strategies/adaptive/references.js";
import { createAdaptiveMetadata } from "../../../physical/strategies/adaptive/metadata.js";
import { rootPolicy } from "../../../physical/codecs/binary/policy-format.js";
import { TransactionConcurrency } from "../../../concurrency/record-lock-manager.js";
import { verifyOfflineRecovery } from "../../../recovery/offline-recovery.js";
import { ResourceExhaustedError } from "../../../resources/resource-manager.js";
import { BinaryCodec } from "../../../physical/codecs/binary/binary-codec.js";

const metadataCodec = new BinaryCodec().metadata;

it.for(["compact", "grouped", "selective"] as const)(
  "preserves logical document limits, sequence rollback and query cleanup under %s",
  async (policy) => {
    const db = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      physicalStorage: { strategy: "adaptive", records: { policy } },
      resources: { maxDocumentBytes: 1024, maxResultBytes: 512 },
    });
    try {
      await db.defineCollection({
        name: "items",
        allowAdditionalFields: false,
        fields: {
          id: { type: "number", primary: true, generated: "increment" },
          body: { type: "string" },
        },
        indexes: [],
      });
      await expect(
        db.transaction((tx) => tx.insertDocument("items", { body: "x".repeat(2048) })),
      ).rejects.toBeInstanceOf(ResourceExhaustedError);
      expect(
        (await db.transaction((tx) => tx.insertDocument("items", { body: "x".repeat(600) }))).id,
      ).toBe(1);
      await expect(db.queryAll({ collection: "items" })).rejects.toBeInstanceOf(
        ResourceExhaustedError,
      );
      expect(db.getMetrics().resources.current.pendingOperations ?? 0).toBe(0);
      expect(db.getMetrics().resources.current.snapshots ?? 0).toBe(0);
      await db.transaction((tx) => tx.updateDocument("items", 1, { body: "ok" }));
      expect((await db.queryAll({ collection: "items" })).map((row) => row.document)).toEqual([
        { body: "ok" },
      ]);
      await db.verifyIntegrity();
    } finally {
      await db.close();
    }
    expect(db.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
  },
);

it("qualifies pessimistic APSE leases, fencing, rollback, outcomes and independent coordination policies", async () => {
  const storage = new MemoryStorageDriver(),
    physicalStorage = {
      strategy: "adaptive" as const,
      indexes: { overrides: { coordination: { pageBytes: { target: 4096 } } } },
    },
    db = new DuraxisDatabase({
      storage,
      physicalStorage,
      transactions: { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    });
  try {
    await db.defineCollection({
      name: "items",
      fields: {
        id: { type: "number", primary: true, generated: "increment" },
        value: { type: "string" },
      },
      indexes: [],
    });
    let committed = "";
    expect(
      (
        await db.transaction(async (tx) => {
          committed = tx.id;
          const row = await tx.insertDocument("items", { value: "one" });
          await tx.updateDocument("items", row.id, { value: "two" });
          return row;
        })
      ).id,
    ).toBe(1);
    await expect(
      db.transaction(async (tx) => {
        await tx.updateDocument("items", 1, { value: "rollback" });
        throw Error("rollback locks");
      }),
    ).rejects.toThrow("rollback locks");
    expect(await db.getDocument("items", 1)).toEqual({ value: "two" });
    expect(await db.resolveCommitOutcome(committed)).toBe("COMMITTED");
    const refs = createAdaptiveReferences(
        "__duraxis/v1",
        new BinaryCodec().references,
        new BinaryCodec().layouts,
      ),
      head = createAdaptiveMetadata(
        "__duraxis/v1",
        refs,
        undefined,
        undefined,
        metadataCodec,
      ).decodeControlHead((await storage.get(refs.manifestKey))!.data);
    for (const root of [head.leaseRoot, head.outcomeRoot])
      if (root) {
        expect(rootPolicy(root).maxNodeBytes).toBe(262144);
        expect(rootPolicy(root).leafBytes).toBe(4096);
      }
    expect((await db.cleanupOwnership()).removedLocks).toBeGreaterThan(0);
    await db.verifyIntegrity();
    await db.close();
    await verifyOfflineRecovery(storage, { physicalStorage });
  } finally {
    await db.close();
  }
});

it("maintains byte-sized trees across deterministic mixed inserts, updates and deletes with independent index policies", async () => {
  const storage = new MemoryStorageDriver(),
    options = {
      storage,
      physicalStorage: {
        strategy: "adaptive" as const,
        indexes: {
          maxEntries: 8,
          pageBytes: { min: 1024, target: 2048, max: 8192 },
          overrides: {
            "items/rank": { maxEntries: 6, pageBytes: { min: 1024, target: 1024, max: 4096 } },
          },
        },
      },
    };
  const db = new DuraxisDatabase(options),
    expected = new Map<number, number>();
  let seed = 17,
    deletes = 0;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  try {
    await db.defineCollection({
      name: "items",
      fields: {
        id: { type: "number", primary: true },
        rank: { type: "number" },
        text: { type: "string" },
      },
      indexes: [{ name: "rank", field: "rank", unique: false }],
    });
    for (let batch = 0; batch < 16; batch++) {
      await db.transaction(async (tx) => {
        for (let n = 0; n < 24; n++) {
          const id = random() % 140;
          if ((random() >>> 16) % 4 === 0) {
            await tx.deleteDocument("items", id);
            if (expected.delete(id)) deletes++;
          } else {
            const rank = random() % 13;
            await tx.upsertDocument("items", { id, rank, text: "x".repeat(random() % 200) });
            expected.set(id, rank);
          }
        }
      });
      const rows = await db.queryAll({
        collection: "items",
        orderBy: [{ field: "$id", direction: "ASC" }],
      });
      expect(rows.map((row) => [row.id, row.document.rank])).toEqual(
        [...expected].sort((a, b) => a[0] - b[0]),
      );
      await db.verifyIntegrity();
    }
    const refs = createAdaptiveReferences(
        "__duraxis/v1",
        new BinaryCodec().references,
        new BinaryCodec().layouts,
      ),
      manifest = createAdaptiveMetadata(
        "__duraxis/v1",
        refs,
        undefined,
        undefined,
        metadataCodec,
      ).decodeManifest((await storage.get(refs.manifestKey))!.data);
    expect(rootPolicy(manifest.primaryRoot!).maxNodeBytes).toBe(8192);
    expect(rootPolicy(manifest.primaryRoot!).leafBytes).toBe(2048);
    expect(rootPolicy(manifest.indexRoots.get("items/rank")!).maxNodeBytes).toBe(4096);
    expect(rootPolicy(manifest.indexRoots.get("items/rank")!).leafBytes).toBe(1024);
    expect(deletes).toBeGreaterThan(0);
    const remaining = [...expected.keys()];
    for (let start = 0; start < remaining.length; start += 20) {
      await db.transaction(async (tx) => {
        for (const id of remaining.slice(start, start + 20)) await tx.deleteDocument("items", id);
      });
      await db.verifyIntegrity();
    }
    expect(await db.queryAll({ collection: "items" })).toEqual([]);
    const empty = createAdaptiveMetadata(
      "__duraxis/v1",
      refs,
      undefined,
      undefined,
      metadataCodec,
    ).decodeManifest((await storage.get(refs.manifestKey))!.data);
    expect(empty.primaryRoot).toBeNull();
    expect(empty.indexRoots.get("items/rank")).toBeNull();
  } finally {
    await db.close();
  }
});

it("rebases disjoint APSE writes and preserves committed outcomes after lost publication responses, checkpointing and GC", async () => {
  const storage = new MemoryStorageDriver(),
    options = { storage, physicalStorage: { strategy: "adaptive" as const } },
    db = new DuraxisDatabase(options);
  try {
    await db.defineCollection({
      name: "items",
      fields: { id: { type: "number", primary: true }, value: { type: "number" } },
      indexes: [],
    });
    await db.transaction(async (tx) => {
      await tx.insertDocument("items", { id: 1, value: 0 });
      await tx.insertDocument("items", { id: 2, value: 0 });
    });
    await db.transaction(async (older) => {
      await older.updateDocument("items", 1, { value: 1 });
      await db.transaction((next) => next.updateDocument("items", 2, { value: 2 }));
    });
    expect((await db.queryAll({ collection: "items" })).length).toBe(2);
    const put = storage.put.bind(storage);
    let lost = false,
      id = "";
    const spy = vi.spyOn(storage, "put").mockImplementation(async (key, bytes, options) => {
      const result = await put(key, bytes, options);
      if (!lost && key.endsWith("/manifest") && result.success) {
        lost = true;
        throw Error("lost response");
      }
      return result;
    });
    await expect(
      db.transaction(async (tx) => {
        id = tx.id;
        await tx.updateDocument("items", 1, { value: 3 });
      }),
    ).rejects.toBeInstanceOf(CommitOutcomeUnknownError);
    spy.mockRestore();
    expect(await db.resolveCommitOutcome(id)).toBe("COMMITTED");
    await db.checkpointHistory();
    const commits = (
      await storage.list(
        createAdaptiveReferences(
          "__duraxis/v1",
          new BinaryCodec().references,
          new BinaryCodec().layouts,
        ).commitPrefix,
      )
    ).length;
    const gc = await db.collectGarbage(storage, {
      dryRun: false,
      exclusiveMaintenance: true,
      olderThanMs: 0,
    });
    expect(gc.commitsScanned).toBe(commits);
    expect(await db.getDocument("items", 1)).toEqual({ value: 3 });
    expect(await db.resolveCommitOutcome(id)).toBe("COMMITTED");
    await db.verifyIntegrity();
  } finally {
    await db.close();
  }
});
