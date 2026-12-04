import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase, defineDuraxisConfig } from "@duraxis/core";
import { AsyncDiskStorageDriver } from "@duraxis/storage-disk";

const directory = await mkdtemp(join(tmpdir(), "duraxis-docs-"));
const config = defineDuraxisConfig({ driver: () => AsyncDiskStorageDriver.open({ directory }) });
try {
  const database = await createDatabase(config);
  try {
    await database.defineCollection({
      name: "users",
      fields: { id: { type: "string", primary: true } },
      indexes: [],
    });
    await database.transaction((tx) => tx.insertDocument("users", { id: "user-1" }));
  } finally {
    await database.close();
  }
  const reopened = await createDatabase(config);
  try {
    assert.ok(await reopened.getDocument("users", "user-1"));
  } finally {
    await reopened.close();
  }
  console.log("Disk reopen example passed");
} finally {
  await rm(directory, { recursive: true, force: true });
}
