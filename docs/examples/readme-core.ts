import assert from "node:assert/strict";
import { createDatabase, defineDuraxisConfig } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const database = await createDatabase(
  defineDuraxisConfig({ driver: () => new MemoryStorageDriver() }),
);
try {
  await database.defineCollection({
    name: "orders",
    fields: {
      id: { type: "string", primary: true },
      status: { type: "string", required: true },
    },
    indexes: [],
  });
  await database.transaction((tx) =>
    tx.insertDocument("orders", { id: "order-1", status: "open" }),
  );
  const order = await database.getDocument("orders", "order-1");
  assert.equal(order?.status, "open");
  console.log(order);
} finally {
  await database.close();
}
