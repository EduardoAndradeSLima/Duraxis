import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import type { StorageDriver } from "@duraxis/storage";
import { DuraxisDatabase } from "../../database/duraxis-database.js";
import { ResourceExhaustedError } from "../../resources/resource-manager.js";
import { CommitOutcomeUnknownError } from "../../errors/commit-outcome-unknown.error.js";

it("retains indexed outcomes across checkpoints, physical GC and independent instances", async () => {
  const storage = new MemoryStorageDriver();
  const db = new DuraxisDatabase({ storage });
  const ids: string[] = [];
  for (let i = 0; i < 80; i++)
    await db.transaction((tx) => {
      ids.push(tx.id);
      tx.put(`key${i}`, new Uint8Array([i]));
    });
  const checkpoint = await db.checkpointHistory();
  await db.collectGarbage(storage, { dryRun: false, exclusiveMaintenance: true, olderThanMs: 0 });
  await db.close();
  const reopened = new DuraxisDatabase({ storage });
  try {
    const before = storage.getMetrics().reads;
    expect(await reopened.resolveCommitOutcome(ids[0]!)).toBe("COMMITTED");
    expect(storage.getMetrics().reads - before).toBeLessThan(20);
    expect(await reopened.getCommitStatus(checkpoint)).toBe("committed");
    for (const id of ids) expect(await reopened.getCommitStatus(id)).toBe("committed");
    expect(await reopened.resolveCommitOutcome(randomUUID())).toBe("UNKNOWN");
    expect(await reopened.verifyHistory()).toBe(1);
  } finally {
    await reopened.close();
  }
});

it("resolves a successful publication whose response was lost, even after checkpointing", async () => {
  const storage = new MemoryStorageDriver();
  let lose = true;
  const transport: StorageDriver = {
    capabilities: storage.capabilities,
    get: storage.get.bind(storage),
    list: storage.list.bind(storage),
    delete: storage.delete.bind(storage),
    put: async (key, data, options) => {
      const result = await storage.put(key, data, options);
      if (lose && key.endsWith("/manifest") && result.success) {
        lose = false;
        throw new Error("lost response");
      }
      return result;
    },
  };
  const db = new DuraxisDatabase({ storage: transport });
  let id = "";
  await expect(
    db.transaction((tx) => {
      id = tx.id;
      tx.put("key", new Uint8Array([1]));
    }),
  ).rejects.toBeInstanceOf(CommitOutcomeUnknownError);
  const other = new DuraxisDatabase({ storage });
  try {
    await other.checkpointHistory();
    expect(await other.resolveCommitOutcome(id)).toBe("COMMITTED");
    expect(await other.transaction((tx) => tx.get("key"))).toEqual(new Uint8Array([1]));
  } finally {
    await db.close();
    await other.close();
  }
});

it("distinguishes exhausted verification budgets from corruption and supports cancellation", async () => {
  const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
  try {
    for (let i = 0; i < 4; i++)
      await db.transaction((tx) => tx.put(`key${i}`, new Uint8Array([i])));
    await expect(db.verifyHistory({ maxReferences: 2 })).rejects.toBeInstanceOf(
      ResourceExhaustedError,
    );
    await expect(db.verifyHistory({ maxReads: 1 })).rejects.toMatchObject({
      resource: "traversalReads",
    });
    await expect(db.verifyHistory({ maxWorkingBytes: 1024 })).rejects.toBeInstanceOf(
      ResourceExhaustedError,
    );
    const controller = new AbortController();
    controller.abort(new Error("stop verification"));
    await expect(db.verifyHistory({ signal: controller.signal })).rejects.toThrow(
      "stop verification",
    );
    expect(await db.verifyHistory()).toBe(4);
    expect(db.getMetrics().resources.current.pendingOperations ?? 0).toBe(0);
    expect(db.getMetrics().resources.current.snapshots ?? 0).toBe(0);
  } finally {
    await db.close();
  }
});

it("verifies history incrementally without retaining the entire chain", async () => {
  const db = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
  try {
    for (let i = 0; i < 7; i++)
      await db.transaction((tx) => tx.put(`key${i}`, new Uint8Array([i])));
    let start: string | null | undefined;
    let total = 0;
    do {
      const page = await db.verifyHistoryPage({ pageSize: 2, start, maxReferences: 3 });
      expect(page.checked).toBeLessThanOrEqual(2);
      total += page.checked;
      start = page.next;
    } while (start);
    expect(total).toBe(7);
  } finally {
    await db.close();
  }
});

it("retains conclusive aborted evidence when expired ownership receipts are removed", async () => {
  const { RecordLockManager } = await import("../../concurrency/record-lock-manager.js");
  const { StorageKeyManager } = await import("../../security/storage-key-manager.js");
  const storage = new MemoryStorageDriver();
  const manager = new RecordLockManager(storage, new StorageKeyManager());
  const id = randomUUID();
  try {
    const { head, version } = await manager.load();
    const leaseRoot = await manager.tables.putLease(head.leaseRoot, {
      ownerId: id,
      fencingToken: "1",
      priority: "1",
      state: "revoked",
      outcome: "aborted",
      expiresAt: Date.now() - 48 * 60 * 60 * 1000,
      lockCount: 0,
    });
    expect(
      await manager.publish(
        { ...head, controlRevision: randomUUID(), fencingSequence: "1", leaseRoot },
        version,
      ),
    ).not.toBeNull();
    const db = new DuraxisDatabase({ storage });
    expect((await db.cleanupOwnership()).removedLeases).toBe(1);
    await db.close();
    const reopened = new DuraxisDatabase({ storage });
    try {
      expect(await reopened.resolveCommitOutcome(id)).toBe("NOT_COMMITTED");
    } finally {
      await reopened.close();
    }
  } finally {
    manager.dispose();
  }
});
