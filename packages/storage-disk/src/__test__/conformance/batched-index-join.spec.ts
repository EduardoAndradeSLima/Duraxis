import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { AsyncDiskStorageDriver } from "../../index.js";

it("retains indexed join semantics after reopening disk storage", async () => {
  const directory = await mkdtemp(join(tmpdir(), "duraxis-join-"));
  let db = new DuraxisDatabase({ storage: await AsyncDiskStorageDriver.open({ directory }) });
  try {
    await db.defineCollection({
      name: "people",
      fields: { id: { type: "number", primary: true }, owner: { type: "number", nullable: true } },
      indexes: [{ name: "owner", unique: false, field: "owner" }],
    });
    await db.transaction(async (tx) => {
      for (const id of [1, 2, 3, 4])
        await tx.insertDocument("people", { id, owner: id < 4 ? 1 : null });
    });
    await db.close({ closeStorage: true });
    db = new DuraxisDatabase({ storage: await AsyncDiskStorageDriver.open({ directory }) });
    const query = {
      collection: "people",
      alias: "p",
      resultMode: "roots" as const,
      joins: [
        {
          type: "left" as const,
          source: "p",
          alias: "child",
          collection: "people",
          keys: [{ source: "$id", target: "owner" }],
        },
      ],
    };
    const page = await db.queryPage({
      ...query,
      orderBy: [{ field: "$id", direction: "ASC" }],
      limit: 1,
    });
    expect(page.rows[0]?.matches?.map((match) => match.child?.id)).toEqual([1, 2, 3]);
    expect((await db.queryAll(query)).map((row) => row.id)).toEqual([1, 2, 3, 4]);
  } finally {
    await db.close({ closeStorage: true });
    await rm(directory, { recursive: true, force: true });
  }
});
