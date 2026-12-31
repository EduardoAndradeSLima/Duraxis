import { promiseHooks } from "node:v8";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { DuraxisDatabase } from "../../index.js";
import { OperationOwner } from "../../resources/operation-owner.js";
import { ResourceScope } from "../../resources/resource-manager.js";

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => (release = resolve));
  return { wait, release };
}

function operation() {
  const storage = new MemoryStorageDriver();
  const disposed = vi.fn();
  const owner = new OperationOwner(new ResourceScope({}), storage, 30_000, disposed);
  onTestFinished(() => owner.finish());
  return { owner, storage, disposed };
}

describe("OperationOwner disposal", () => {
  it("waits for the selected owner independently of other operations", async () => {
    const { owner, disposed } = operation();
    const other = operation();
    const drained = owner.whenDisposed().then(() => disposed.mock.calls.length);
    await Promise.resolve();
    owner.finish();
    expect(await drained).toBe(1);
    expect(other.owner.isDisposed).toBe(false);
  });

  it("shares a single pending promise across observers", async () => {
    const { owner } = operation();
    const first = owner.whenDisposed();
    expect(owner.whenDisposed()).toBe(first);
    owner.finish();
    await first;
  });

  it("returns an already settled promise to a late observer", async () => {
    const { owner } = operation();
    owner.finish();
    const notified = vi.fn();
    void owner.whenDisposed().then(notified);
    await Promise.resolve();
    expect(notified).toHaveBeenCalledOnce();
  });

  it("keeps the scope alive after cancellation until both the read and cleanup settle", async () => {
    const { owner, storage, disposed } = operation();
    const read = barrier();
    const cleanup = barrier();
    const reason = new Error("cancelled");
    const notified = vi.fn();
    const drained = owner.whenDisposed().then(notified);
    vi.spyOn(storage, "get").mockImplementationOnce(async () => {
      await read.wait;
      return null;
    });
    owner.holdCleanup(cleanup.wait);
    const pending = owner.storage.get("slow");
    const waiting = owner.wait(pending);
    owner.cancel(reason);
    try {
      await expect(waiting).rejects.toBe(reason);
      expect(owner.pendingOperations).toBe(2);
      expect(owner.scope.metrics().current.pendingOperations).toBe(1);
      expect(notified).not.toHaveBeenCalled();
      read.release();
      await expect(pending).rejects.toBe(reason);
      expect(owner.pendingOperations).toBe(1);
      expect(owner.scope.metrics().current.pendingOperations ?? 0).toBe(0);
      expect(disposed).not.toHaveBeenCalled();
      expect(notified).not.toHaveBeenCalled();
    } finally {
      read.release();
      cleanup.release();
    }
    await drained;
    expect(owner.pendingOperations).toBe(0);
    expect(disposed).toHaveBeenCalledOnce();
    expect(notified).toHaveBeenCalledOnce();
  });

  it("completes disposal even when held cleanup rejects", async () => {
    const { owner, disposed } = operation();
    owner.holdCleanup(Promise.reject(new Error("cleanup failed")));
    owner.finish();
    expect(owner.isDisposed).toBe(false);
    await owner.whenDisposed();
    expect(owner.isDisposed).toBe(true);
    expect(owner.pendingOperations).toBe(0);
    expect(disposed).toHaveBeenCalledOnce();
  });

  it("notifies observers without swallowing a disposal callback error", async () => {
    const { owner, disposed } = operation();
    const failure = new Error("disposal callback failed");
    disposed.mockImplementationOnce(() => {
      throw failure;
    });
    const drained = owner.whenDisposed();
    expect(() => owner.finish()).toThrow(failure);
    await expect(drained).resolves.toBeUndefined();
  });

  it("disposes only once when finish is repeated before and after cleanup", async () => {
    const { owner, disposed } = operation();
    const cleanup = barrier();
    owner.holdCleanup(cleanup.wait);
    owner.finish();
    owner.finish();
    expect(disposed).not.toHaveBeenCalled();
    cleanup.release();
    await cleanup.wait;
    owner.finish();
    expect(disposed).toHaveBeenCalledOnce();
  });

  it("allocates no promises for an unobserved synchronous lifetime", () => {
    const scope = new ResourceScope({});
    const storage = new MemoryStorageDriver();
    let count = 0;
    const stop = promiseHooks.onInit(() => {
      count++;
    });
    try {
      new OperationOwner(scope, storage, 30_000, () => {}).finish();
    } finally {
      stop();
    }
    expect(count).toBe(0);
  });

  it("keeps storage open until a cancelled database read settles", async () => {
    const storage = Object.assign(new MemoryStorageDriver(), { close: vi.fn(async () => {}) });
    const db = new DuraxisDatabase({ storage });
    const entered = barrier();
    const read = barrier();
    try {
      await db.transaction((tx) => tx.put("slow", new Uint8Array([1])));
      const work = db.transaction(async (tx) => {
        vi.spyOn(storage, "get").mockImplementationOnce(async () => {
          entered.release();
          await read.wait;
          return null;
        });
        return tx.get("slow");
      });
      await Promise.race([
        entered.wait,
        work.then(() => {
          throw new Error("Expected a storage read");
        }),
      ]);
      const closing = db.close({ closeStorage: true, timeoutMs: 5000 });
      expect(db.close()).toBe(closing);
      await expect(work).rejects.toThrow(/shutting down/i);
      expect(storage.close).not.toHaveBeenCalled();
      read.release();
      await closing;
      expect(storage.close).toHaveBeenCalledOnce();
    } finally {
      read.release();
      await db.close({ closeStorage: true });
    }
  });
});
