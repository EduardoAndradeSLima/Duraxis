import { expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { StorageKeyManager } from "../../security/storage-key-manager.js";
import { BPlusTreeNodeStore } from "../bptree/bptree-node-store.js";
import { BPlusTreeNodeCache } from "../bptree/bptree-node-cache.js";
import { BPlusTree } from "../bptree/bptree.js";
import { BPlusTreeValidator } from "../bptree/bptree-validator.js";
import { encodeNode, MAX_NODE_BYTES } from "../../physical/codecs/json/page-format.js";

it("retains 1 MiB codec/read limits and configurable pages above the 64 KiB default", async () => {
  const storage = new MemoryStorageDriver(),
    keys = new StorageKeyManager();
  const store = new BPlusTreeNodeStore(storage, keys),
    cache = new BPlusTreeNodeCache(store);
  const value = new Uint8Array(80 * 1024).fill(7),
    key = new Uint8Array([1]);
  try {
    expect(MAX_NODE_BYTES).toBe(1024 * 1024);
    expect(BPlusTreeValidator.length).toBe(1);
    const tree = new BPlusTree(cache, { maxNodeBytes: MAX_NODE_BYTES });
    const root = (await tree.batch(null, [{ type: "put", key, value }]))!;
    const page = await store.read(root);
    expect(encodeNode(page).byteLength).toBeGreaterThan(64 * 1024);
    expect(await tree.get(root, key)).toEqual(value);
    expect((await new BPlusTreeValidator(cache, 32, MAX_NODE_BYTES).validate(root)).valid).toBe(
      true,
    );
    await expect(store.read(root, { maxBytes: 64 * 1024 })).rejects.toThrow();
    await expect(cache.read(root, { maxBytes: 64 * 1024 })).rejects.toThrow();
    expect(() => new BPlusTree(store, { maxNodeBytes: MAX_NODE_BYTES + 1 })).toThrow();
    expect(() => new BPlusTreeValidator(store, null as never)).toThrow("maximum key count");
    expect(() => new BPlusTreeValidator(store, 32, null as never)).toThrow("page byte limit");
    await expect(new BPlusTree(store).batch(null, [{ type: "put", key, value }])).rejects.toThrow();
  } finally {
    cache.dispose();
  }
});
