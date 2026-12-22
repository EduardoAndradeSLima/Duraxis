import assert from "node:assert/strict";
import { DuraxisDatabase } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { Column, DuraxisORM, Entity, PrimaryGeneratedColumn } from "@duraxis/orm";

@Entity("entries")
class Entry {
  @PrimaryGeneratedColumn("increment") id!: number;
  @Column({ type: "number", required: true }) balance!: number;
  @Column({ type: "json", nullable: true }) payload!: unknown;
}

const storage = new MemoryStorageDriver();
const source = new DuraxisDatabase({ storage, namespace: "classic-example" });
const destination = new DuraxisDatabase({
  storage,
  namespace: "adaptive-example",
  physicalCodec: "binary",
  physicalStorage: {
    strategy: "adaptive",
    records: { policy: "compact" },
    indexes: {
      policy: "fixed",
      leafBytes: 4 * 1024,
      internalBytes: 4 * 1024,
      maintenance: { mode: "manual" },
    },
  },
});
const sourceOrm = new DuraxisORM({
  database: source,
  entities: [Entry],
  schema: { mode: "create" },
});
let destinationOrm: DuraxisORM | undefined;
try {
  await sourceOrm.initialize();
  const original = await sourceOrm.getRepository(Entry).save({
    balance: 42,
    payload: { unicode: "é😀", nested: [true, null, 1] },
  });
  // Keep source writes stopped across all migration batches.
  let phase = "";
  for (let batch = 0; batch < 100 && phase !== "ready"; batch++)
    phase = (await source.migratePhysicalStorage(destination, { authorize: true, maxRecords: 1 }))
      .phase;
  assert.equal(phase, "ready");
  await source.migratePhysicalStorage(destination, { authorize: true, cutover: true });
  // Application routing changes explicitly after the verified cutover receipt.
  destinationOrm = new DuraxisORM({
    database: destination,
    entities: [Entry],
    schema: { mode: "validate" },
  });
  await destinationOrm.initialize();
  const entries = destinationOrm.getRepository(Entry);
  assert.deepEqual(await entries.findById(original.id), original);
  const next = await entries.save({ balance: 7, payload: null });
  assert.equal(next.id, original.id + 1);
  assert.equal(await sourceOrm.getRepository(Entry).findById(next.id), null);
  await destination.verifyIntegrity();
  console.log("APSE migration, ORM and sequence continuity example passed");
} finally {
  await destinationOrm?.close();
  await destination.close();
  await sourceOrm.close();
  await source.close();
}
