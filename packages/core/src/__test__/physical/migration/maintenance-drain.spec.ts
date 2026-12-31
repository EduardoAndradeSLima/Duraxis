import { setImmediate as nextTurn } from "node:timers/promises";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { expect, it, vi } from "vitest";
import { DuraxisDatabase } from "../../../database/duraxis-database.js";

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => (release = resolve));
  return { wait, release };
}

it.each(["source", "destination", "callback", "source shutdown during callback"] as const)(
  "keeps both drivers exclusive while draining the %s operation",
  async (stage) => {
    const from = new MemoryStorageDriver();
    const to = new MemoryStorageDriver();
    const source = new DuraxisDatabase({ storage: from, namespace: "source" });
    const destination = new DuraxisDatabase({ storage: to, namespace: "target" });
    const readers = [from, to].map((storage) => new DuraxisDatabase({ storage }));
    const entered = barrier();
    const blocked = barrier();
    const controller = new AbortController();
    const reason = new Error("cancel migration");
    const pause = async () => {
      entered.release();
      await blocked.wait;
    };
    if (stage === "callback" || stage === "source shutdown during callback") {
      // The second ownership check runs inside the administrative transaction.
      const verify = from.verifyExclusiveOwnership.bind(from);
      vi.spyOn(from, "verifyExclusiveOwnership")
        .mockImplementationOnce(verify)
        .mockImplementationOnce(pause);
    } else {
      const storage = stage === "source" ? from : to;
      const verify = to.verifyExclusiveOwnership.bind(to);
      vi.spyOn(to, "verifyExclusiveOwnership").mockImplementationOnce(async () => {
        await verify();
        vi.spyOn(storage, "get").mockImplementationOnce(async () => {
          await pause();
          return null;
        });
      });
    }
    let settled = false;
    let closing: Promise<void> | undefined;
    const closed = vi.fn();
    const result = source
      .migratePhysicalStorage(destination, {
        authorize: true,
        signal: controller.signal,
      })
      .then(
        () => null,
        (error: unknown) => error,
      )
      .finally(() => {
        settled = true;
      });
    try {
      await Promise.race([
        entered.wait,
        result.then((error) => {
          throw error ?? new Error("Expected blocked migration");
        }),
      ]);
      for (const reader of readers)
        await expect(reader.transaction(() => {})).rejects.toThrow(/exclusive maintenance/);
      if (stage === "callback") controller.abort(reason);
      else closing = (stage === "destination" ? destination : source).close().then(closed);
      await nextTurn();
      expect(closed).not.toHaveBeenCalled();
      expect(settled).toBe(false);
      for (const reader of readers)
        await expect(reader.transaction(() => {})).rejects.toThrow(/exclusive maintenance/);
      blocked.release();
      const failure = await result;
      if (stage === "callback") expect(failure).toBe(reason);
      else expect(failure).toMatchObject({ name: "OperationCancelledError" });
      await closing;
      for (const reader of readers) await reader.transaction(() => {});
    } finally {
      blocked.release();
      await result;
      await Promise.all([source, destination, ...readers].map((db) => db.close()));
    }
  },
);
