import { describe, it, expect } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase, TransactionConflictError } from "../index.js";

describe("record dependency validation", () => {
  it.each([false, true])(
    "validates competing records (same=%s) without repeating callbacks",
    async (same) => {
      const storage = new MemoryStorageDriver();
      const first = new DuraxisDatabase({ storage });
      const second = new DuraxisDatabase({ storage });
      await first.defineCollection({
        name: "accounts",
        fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
        indexes: [],
      });
      await first.transaction(async (tx) => {
        await tx.insertDocument("accounts", { id: 1, balance: 0 });
        await tx.insertDocument("accounts", { id: 2, balance: 0 });
      });
      let release!: () => void;
      let ready!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        ready = resolve;
      });
      let calls = 0;
      const pending = first.transaction(async (tx) => {
        calls++;
        const row = await tx.getDocument("accounts", 1);
        ready();
        await gate;
        await tx.updateDocument("accounts", 1, { balance: (row!.balance as number) + 1 });
      });
      await started;
      await second.transaction((tx) => tx.updateDocument("accounts", same ? 1 : 2, { balance: 5 }));
      release();
      if (same) await expect(pending).rejects.toBeInstanceOf(TransactionConflictError);
      else await pending;
      expect(calls).toBe(1);
      expect((await first.getDocument("accounts", 1))!.balance).toBe(same ? 5 : 1);
      expect((await first.getDocument("accounts", 2))!.balance).toBe(same ? 0 : 5);
      await first.verifyIntegrity();
      await Promise.all([first.close(), second.close()]);
    },
  );
});

it("rejects inconsistent data roots reused under the same data generation", async () => {
  const { decodeManifest, encodeManifest, MANIFEST_KEY } = await import("../commit/manifest.js");
  const storage = new MemoryStorageDriver(),
    first = new DuraxisDatabase({ storage }),
    second = new DuraxisDatabase({ storage });
  await first.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await first.transaction(async (tx) => {
    await tx.insertDocument("accounts", { id: 1, balance: 1 });
    await tx.insertDocument("accounts", { id: 2, balance: 2 });
  });
  const before = decodeManifest((await storage.get(MANIFEST_KEY))!.data);
  await expect(
    first.transaction(async (tx) => {
      await tx.getDocument("accounts", 1);
      await second.transaction((candidate) =>
        candidate.updateDocument("accounts", 1, { balance: 9 }),
      );
      const current = (await storage.get(MANIFEST_KEY))!,
        data = decodeManifest(current.data);
      const forged = encodeManifest({
        ...data,
        transactionId: before.transactionId,
        commitHead: before.commitHead,
      });
      expect(
        await storage.put(MANIFEST_KEY, forged, {
          condition: { type: "if-version", version: current.version },
        }),
      ).toMatchObject({ success: true });
      await tx.updateDocument("accounts", 2, { balance: 20 });
    }),
  ).rejects.toThrow("Data generation reused with inconsistent snapshot");
  expect((await first.getDocument("accounts", 2))!.balance).toBe(2);
  await Promise.all([first.close(), second.close()]);
});

it("keeps cached immutable reads within pending-operation and memory admission", async () => {
  const { ResourceExhaustedError } = await import("../resources/resource-manager.js");
  const database = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    resources: { maxPendingOperations: 2 },
  });
  await database.transaction((tx) => tx.put("value", new Uint8Array(4096).fill(7)));
  await database.transaction(async (tx) => {
    expect((await tx.get("value"))![0]).toBe(7);
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => tx.get("value")));
    const failures = results.filter((result) => result.status === "rejected");
    expect(failures.length).toBeGreaterThan(0);
    for (const result of failures)
      if (result.status === "rejected")
        expect(result.reason).toBeInstanceOf(ResourceExhaustedError);
    expect((await tx.get("value"))![0]).toBe(7);
    expect(database.getMetrics().resources.highWater.pendingOperations).toBeLessThanOrEqual(2);
  });
  expect(database.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
  await database.close();
});
