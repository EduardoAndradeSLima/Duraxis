import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DuraxisDatabase, TransactionConcurrency, TransactionConflictError } from "@duraxis/core";
import { AsyncDiskStorageDriver } from "../index.js";
it("preserves pessimistic commit, rollback and ownership across Disk close and reopen", async () => {
  const directory = await mkdtemp(join(tmpdir(), "duraxis-pessimistic-"));
  let storage = await AsyncDiskStorageDriver.open({ directory });
  let first = new DuraxisDatabase({ storage }),
    second = new DuraxisDatabase({ storage });
  try {
    await first.defineCollection({
      name: "accounts",
      fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
      indexes: [],
    });
    await first.transaction((tx) => tx.insertDocument("accounts", { id: 1, balance: 10 }));
    await first.transaction(
      async (owner) => {
        const row = await owner.getDocument("accounts", 1);
        await expect(
          second.transaction((tx) => tx.updateDocument("accounts", 1, { balance: 99 })),
        ).rejects.toBeInstanceOf(TransactionConflictError);
        await owner.updateDocument("accounts", 1, { balance: (row!.balance as number) + 1 });
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    );
    await Promise.all([first.close(), second.close()]);
    await storage.close();
    storage = await AsyncDiskStorageDriver.open({ directory });
    first = new DuraxisDatabase({ storage });
    second = new DuraxisDatabase({ storage });
    await expect(
      first.transaction(
        async (tx) => {
          expect((await tx.getDocument("accounts", 1))!.balance).toBe(11);
          await tx.updateDocument("accounts", 1, { balance: 100 });
          throw Error("rollback");
        },
        { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
      ),
    ).rejects.toThrow("rollback");
    await second.transaction(
      async (tx) => {
        expect((await tx.getDocument("accounts", 1))!.balance).toBe(11);
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, onLocked: "nowait" },
    );
    await first.verifyIntegrity();
  } finally {
    await Promise.all([first.close(), second.close()]);
    await storage.close();
    await rm(directory, { recursive: true, force: true });
  }
});
