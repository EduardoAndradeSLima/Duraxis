import assert from "node:assert/strict";
import { createDatabase, defineDuraxisConfig, TransactionConcurrency } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const database = await createDatabase(
  defineDuraxisConfig({ driver: () => new MemoryStorageDriver() }),
);
try {
  await database.defineCollection({
    name: "capacity",
    fields: {
      id: { type: "string", primary: true },
      available: { type: "number", required: true, integer: true, min: 0 },
    },
    indexes: [],
  });
  await database.transaction((tx) => tx.insertDocument("capacity", { id: "room", available: 1 }));
  async function reserve() {
    return database.transaction(
      async (tx) => {
        const record = await tx.getDocument("capacity", "room");
        if (!record || typeof record.available !== "number") throw new Error("Capacity missing");
        if (record.available < 1) return false;
        await tx.updateDocument("capacity", "room", { available: record.available - 1 });
        return true;
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    );
  }
  const results = await Promise.allSettled([reserve(), reserve()]);
  const successes = results.filter(
    (result) => result.status === "fulfilled" && result.value,
  ).length;
  assert.equal(successes, 1);
  assert.equal((await database.getDocument("capacity", "room"))?.available, 0);
  console.log("Concurrent reservation example passed");
} finally {
  await database.close();
}
