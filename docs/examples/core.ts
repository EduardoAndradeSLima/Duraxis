import assert from "node:assert/strict";
import { createDatabase, defineDuraxisConfig } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const config = defineDuraxisConfig({ driver: () => new MemoryStorageDriver() });
const database = await createDatabase(config);
try {
  await database.defineCollection({
    name: "projects",
    fields: {
      id: { type: "string", primary: true },
      available: { type: "number", required: true, integer: true, min: 0 },
    },
    indexes: [],
  });
  await database.transaction(async (tx) => {
    await tx.insertDocument("projects", { id: "project-1", available: 3 });
  });
  const first = await database.getDocument("projects", "project-1");
  assert.equal(first?.available, 3);
  await database.transaction(async (tx) => {
    await tx.updateDocument("projects", "project-1", { available: 2 });
  });
  assert.equal((await database.getDocument("projects", "project-1"))?.available, 2);
  const counts = await database.aggregateAll({
    collection: "projects",
    relational: { select: [{ type: "aggregate", function: "count", field: "*", alias: "count" }] },
  });
  assert.equal(counts[0]?.count, 1);
  await database.transaction(async (tx) => {
    await tx.deleteDocument("projects", "project-1");
  });
  assert.equal(await database.getDocument("projects", "project-1"), null);
  console.log("Core example passed");
} finally {
  await database.close();
}
