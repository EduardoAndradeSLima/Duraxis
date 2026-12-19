import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decodeDocument, DuraxisDatabase, recordKey } from "@duraxis/core";
import { AsyncDiskStorageDriver } from "../index.js";

it("preserves an encrypted field through a disk reopen and a partial update", async () => {
  const directory = await mkdtemp(join(tmpdir(), "duraxis-field-"));
  const open = async () =>
    new DuraxisDatabase({
      storage: await AsyncDiskStorageDriver.open({ directory }),
      encryption: { keys: { personal: Buffer.alloc(32, 1) } },
    });
  let db = await open();
  const key = recordKey("readers", "r1");
  const notes = "reserved for the next reading group";
  try {
    await db.defineCollection({
      name: "readers",
      fields: {
        id: { type: "string", primary: true },
        name: { type: "string" },
        notes: { type: "string", required: true, encrypted: { mode: "randomized" } },
      },
      indexes: [],
    });
    await db.transaction((tx) => tx.insertDocument("readers", { id: "r1", name: "Ada", notes }));
    await db.close({ closeStorage: true });
    db = await open();
    const raw = await db.snapshot((reader) => reader.get(key));
    expect(Buffer.from(raw!).includes(Buffer.from(notes))).toBe(false);
    const encrypted = decodeDocument(raw!).notes;
    expect(encrypted).toMatchObject({ keyId: "personal", version: 1 });
    await db.transaction((tx) => tx.updateDocument("readers", "r1", { name: "Grace" }));
    const updated = await db.snapshot((reader) => reader.get(key));
    expect(decodeDocument(updated!).notes).toEqual(encrypted);
    expect(await db.getDocument("readers", "r1")).toEqual({ name: "Grace" });
    expect(
      (await db.queryAll({ collection: "readers", decrypt: ["notes"] }))[0]!.document,
    ).toStrictEqual({ name: "Grace", notes });
    await db.verifyIntegrity();
  } finally {
    await db.close({ closeStorage: true });
    await rm(directory, { recursive: true, force: true });
  }
});
