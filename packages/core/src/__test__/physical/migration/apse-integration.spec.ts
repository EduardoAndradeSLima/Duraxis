import { expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { createRequire } from "node:module";

import { DuraxisDatabase } from "../../../database/duraxis-database.js";
import { verifyOfflineRecovery } from "../../../recovery/offline-recovery.js";
import { TransactionConflictError } from "../../../errors/transaction-conflict.error.js";
import type { StorageDriver } from "@duraxis/storage";

const parent = {
  name: "parents",
  fields: {
    id: { type: "number", primary: true, generated: "increment" },
    name: { type: "string" },
  },
  indexes: [],
} as const;
const child = {
  name: "children",
  fields: {
    id: { type: "string", primary: true },
    parentId: { type: "number", nullable: true },
    payload: { type: "json" },
  },
  indexes: [],
  foreignKeys: [
    {
      name: "parent",
      field: "parentId",
      references: { collection: "parents", field: "$id" },
      onDelete: "SET_NULL",
    },
  ],
} as const;

it.for(["memory", "disk", "s3-test"] as const)(
  "qualifies binary metadata, sequences, foreign keys, idempotency and recovery on %s",
  { timeout: 30000 },
  async (backend) => {
    const { AsyncDiskStorageDriver } = await import(
      new URL("../../../../../storage-disk/dist/index.js", import.meta.url).href
    );
    const { S3StorageDriver } = await import(
      new URL("../../../../../storage-s3/dist/index.js", import.meta.url).href
    );
    const { FakeS3Transport, testOptions } = await import(
      new URL("../../../../../storage-s3/src/__test__/driver/fake-s3.transport.ts", import.meta.url)
        .href
    );
    const directory = await mkdtemp(join(tmpdir(), "duraxis-apse-"));
    let storage: StorageDriver,
      restore = () => {};
    if (backend === "disk") storage = await AsyncDiskStorageDriver.open({ directory });
    else if (backend === "s3-test") {
      const require = createRequire(
          new URL("../../../../../storage-s3/package.json", import.meta.url),
        ),
        { S3Client } = require("@aws-sdk/client-s3");
      const transport = new FakeS3Transport(),
        spy = vi
          .spyOn(S3Client.prototype, "send")
          .mockImplementation((command) => transport.send(command));
      restore = () => spy.mockRestore();
      storage = new S3StorageDriver(testOptions);
    } else storage = new MemoryStorageDriver();
    const physicalStorage = {
      strategy: "adaptive" as const,
      records: { policy: "selective" as const },
    };
    let db = new DuraxisDatabase({ storage, physicalStorage });
    try {
      await db.defineCollections([parent, child]);
      const first = await db.transaction(async (tx) => {
        const inserted = await tx.insertDocument("parents", { name: "one" });
        await tx.insertDocument("children", {
          id: "a",
          parentId: inserted.id,
          payload: { unicode: "é😀\ud800", null: null, values: [1, true] },
        });
        return inserted.id;
      });
      expect(first).toBe(1);
      expect(
        (await db.transactionOnce("once", (tx) => tx.insertDocument("parents", { name: "two" })))
          .applied,
      ).toBe(true);
      expect(
        (
          await db.transactionOnce("once", () => {
            throw Error("must not run");
          })
        ).applied,
      ).toBe(false);
      await db.transaction(async (tx) => {
        await tx.deleteDocument("parents", 1);
      });
      expect((await db.getDocument("children", "a"))?.parentId).toBeNull();
      await db.verifyIntegrity();
      await db.close();
      await verifyOfflineRecovery(storage, { physicalStorage });
      db = new DuraxisDatabase({ storage, physicalStorage });
      expect((await db.getDocument("children", "a"))?.payload).toEqual({
        unicode: "é😀\ud800",
        null: null,
        values: [1, true],
      });
      expect(
        (await db.transaction((tx) => tx.insertDocument("parents", { name: "three" }))).id,
      ).toBe(3);
      await db.verifyIntegrity();
    } finally {
      await db.close({ closeStorage: true });
      restore();
      if (dirname(directory) !== tmpdir() || !basename(directory).startsWith("duraxis-apse-"))
        throw Error("Invalid test cleanup directory");
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it("preserves old layouts and snapshots and rejects stale collection lineage after recreation", async () => {
  const storage = new MemoryStorageDriver(),
    db = new DuraxisDatabase({ storage, physicalStorage: { strategy: "adaptive" } });
  const schema = {
    name: "items",
    fields: { id: { type: "string", primary: true }, value: { type: "string" } },
    indexes: [],
  } as const;
  try {
    await db.defineCollection(schema);
    await db.transaction((tx) => tx.insertDocument("items", { id: "a", value: "old" }));
    await db.transaction(async (old) => {
      expect((await old.getDocument("items", "a"))?.value).toBe("old");
      await db.transaction(async (next) => {
        next.alterCollection("items", {
          ...schema,
          fields: { ...schema.fields, extra: { type: "boolean", nullable: true } },
        });
        await next.updateDocument("items", "a", { extra: true });
      });
      expect(await old.getDocument("items", "a")).toEqual({ value: "old" });
    });
    expect(await db.getDocument("items", "a")).toEqual({ value: "old", extra: true });
    await expect(
      db.transaction(async (old) => {
        await old.getDocument("items", "new");
        await db.transaction(async (next) => {
          await next.dropCollection("items");
        });
        await db.defineCollection(schema);
        await old.insertDocument("items", { id: "new", value: "stale" });
      }),
    ).rejects.toBeInstanceOf(TransactionConflictError);
    expect(await db.getDocument("items", "new")).toBeNull();
  } finally {
    await db.close();
  }
});
