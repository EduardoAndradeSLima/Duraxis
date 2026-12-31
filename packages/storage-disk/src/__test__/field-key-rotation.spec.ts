import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { AsyncDiskStorageDriver } from "../index.js";

it("resumes field rotation across disk reopens and reads current values without the old key", async ({
  onTestFinished,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "duraxis-rotation-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const keys = { old: Buffer.alloc(32, 1), current: Buffer.alloc(32, 2) };
  const open = async (activeKeyId: string, ring: Record<string, Uint8Array> = keys) =>
    new DuraxisDatabase({
      storage: await AsyncDiskStorageDriver.open({ directory }),
      encryption: { activeKeyId, keys: ring },
      cursorEncryption: { activeKeyId: "progress", keys: { progress: Buffer.alloc(32, 3) } },
    });
  let db = await open("old");
  try {
    await db.defineCollection({
      name: "readers",
      fields: {
        id: { primary: true, type: "string" },
        notes: { type: "string", encrypted: { mode: "randomized" } },
      },
      indexes: [],
    });
    await db.transaction(async (tx) => {
      for (const id of ["a", "b"]) await tx.insertDocument("readers", { id, notes: id });
    });
    await db.close({ closeStorage: true });
    db = await open("current");
    let result = await db.rotateEncryptionKey("old", { maxRecords: 1 });
    expect(result.rotatedFields).toBe(1);
    for (let i = 0; !result.complete && i < 3; i++) {
      await db.close({ closeStorage: true });
      db = await open("current");
      result = await db.rotateEncryptionKey("old", {
        maxRecords: 1,
        continuation: result.continuation,
      });
    }
    expect(result.references).toMatchObject({
      complete: true,
      defaultFields: 0,
      explicitFields: 0,
      schemaReferences: 0,
    });
    await db.close({ closeStorage: true });
    db = await open("current", { current: keys.current });
    const rows = await db.queryAll({ collection: "readers", decrypt: ["notes"] });
    expect(rows.map((row) => row.document.notes).sort()).toEqual(["a", "b"]);
    await db.verifyIntegrity();
  } finally {
    await db.close({ closeStorage: true });
  }
}, 60000);
