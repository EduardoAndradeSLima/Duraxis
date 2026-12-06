import { expect, it } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { createSnapshot, validateSnapshot } from "../schema.js";
import { MigrationRunner } from "../runner.js";
it("identifies schema snapshot V1 separately from beta snapshots", () => {
  const snapshot = createSnapshot(null, null, []);
  expect(snapshot).toMatchObject({ identity: "duraxis.stable.schema", formatVersion: 1 });
  validateSnapshot(snapshot);
  const { identity, ...beta } = snapshot;
  expect(() => validateSnapshot(beta as never)).toThrow();
});
it("rejects beta migration history without rewriting it", async () => {
  const storage = new MemoryStorageDriver();
  const db = new DuraxisDatabase({ storage });
  await db.transaction((tx) =>
    tx.putMetadata(
      "migrations",
      Buffer.from(JSON.stringify({ formatVersion: 1, revision: "", entries: [] })),
    ),
  );
  const writes = storage.getMetrics().writes;
  await expect(new MigrationRunner(db, []).status()).rejects.toThrow("Invalid migration history");
  expect(storage.getMetrics().writes).toBe(writes);
  await db.close();
});
