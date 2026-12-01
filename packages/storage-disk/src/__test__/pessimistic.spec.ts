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

it.each(["score", "id"] as const)(
  "rolls back %s tightening against a concurrent Disk insert and preserves the old schema on reopen",
  async (field) => {
    const directory = await mkdtemp(join(tmpdir(), "duraxis-schema-race-"));
    let storage = await AsyncDiskStorageDriver.open({ directory });
    let first = new DuraxisDatabase({ storage });
    let second = new DuraxisDatabase({ storage });
    const schema = {
      name: "schema_race",
      fields: {
        id: { type: "number" as const, primary: true },
        score: { type: "number" as const },
      },
      indexes: [],
    };
    let ready!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await first.defineCollection(schema);
      const migration = first.transaction(async (tx) => {
        tx.alterCollection("schema_race", {
          ...schema,
          fields: {
            ...schema.fields,
            [field]: { ...schema.fields[field], min: field === "id" ? 2 : 0 },
          },
        });
        ready();
        await gate;
      });
      const rejected = expect(migration).rejects.toThrow();
      await started;
      await second.transaction((tx) => tx.insertDocument("schema_race", { id: 1, score: -1 }));
      release();
      await rejected;
      await Promise.all([first.close(), second.close()]);
      await storage.close();
      storage = await AsyncDiskStorageDriver.open({ directory });
      first = new DuraxisDatabase({ storage });
      second = new DuraxisDatabase({ storage });
      expect((await first.getCollectionDefinitions())[0]?.fields?.[field].min).toBeUndefined();
      expect(await second.getDocument("schema_race", 1)).toEqual({ score: -1 });
      await first.verifyIntegrity();
    } finally {
      release?.();
      await Promise.all([first.close(), second.close()]);
      await storage.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
