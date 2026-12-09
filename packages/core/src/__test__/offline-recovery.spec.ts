import { randomUUID } from "node:crypto";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { expect, it, vi } from "vitest";
import { DuraxisDatabase, verifyOfflineRecovery } from "../index.js";
import { decodeControlHead, encodeControlHead } from "../commit/manifest.js";
import { StorageKeyManager } from "../security/storage-key-manager.js";
import { BPlusTree } from "../indexes/bptree/bptree.js";
import { BPlusTreeNodeStore } from "../indexes/bptree/bptree-node-store.js";
import { BPlusTreeNodeCache } from "../indexes/bptree/bptree-node-cache.js";

it.each(["json", "segmented"] as const)(
  "verifies every namespace and transaction evidence without mutating %s data",
  async (recordFormat) => {
    const storage = new MemoryStorageDriver();
    for (const namespace of ["first", "second"]) {
      const db = new DuraxisDatabase({ storage, namespace, recordFormat });
      await db.defineCollection({
        name: "records",
        fields: {
          id: { type: "number", primary: true, generated: "increment" },
          value: { type: "number" },
        },
        indexes: [{ name: "by_value", field: "value", unique: false }],
      });
      await db.transaction((tx) => tx.insertDocument("records", { value: 17 }));
      await db.close();
    }
    const put = vi.spyOn(storage, "put");
    const remove = vi.spyOn(storage, "delete");
    await verifyOfflineRecovery(storage);
    expect(put).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  },
);

it.each(["missing-outcomes", "invalid-outcomes", "transaction-lock"] as const)(
  "fails closed on %s without attempting repair",
  async (mode) => {
    const storage = new MemoryStorageDriver();
    const db = new DuraxisDatabase({ storage });
    await db.transaction((tx) => tx.put("retained", new Uint8Array([1])));
    await db.close();
    const keys = new StorageKeyManager();
    const stored = (await storage.get(keys.manifestKey))!;
    const head = decodeControlHead(stored.data, keys);
    if (mode === "missing-outcomes") {
      await storage.put(keys.manifestKey, encodeControlHead({ ...head, outcomeRoot: null }, keys), {
        condition: { type: "if-version", version: stored.version },
      });
    } else {
      const cache = new BPlusTreeNodeCache(new BPlusTreeNodeStore(storage, keys), 64, 1024 * 1024);
      const root = await new BPlusTree(cache).batch(null, [
        {
          type: "put",
          key: new TextEncoder().encode(randomUUID()),
          value: new TextEncoder().encode("invalid evidence"),
        },
      ]);
      cache.dispose();
      await storage.put(
        keys.manifestKey,
        encodeControlHead(
          {
            ...head,
            ...(mode === "invalid-outcomes" ? { outcomeRoot: root } : { lockRoot: root }),
          },
          keys,
        ),
        { condition: { type: "if-version", version: stored.version } },
      );
    }
    const put = vi.spyOn(storage, "put");
    await expect(verifyOfflineRecovery(storage)).rejects.toThrow();
    expect(put).not.toHaveBeenCalled();
  },
);
