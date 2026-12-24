import { describe, expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { BPlusTree } from "../bptree/bptree.js";
import { BPlusTreeNodeCache } from "../bptree/bptree-node-cache.js";
import { BPlusTreeNodeStore } from "../bptree/bptree-node-store.js";
import { ResourceScope, ResourceExhaustedError } from "../../resources/resource-manager.js";
import { StorageKeyManager } from "../../security/storage-key-manager.js";
function fixture(limit: number) {
  const storage = new MemoryStorageDriver();
  const resources = new ResourceScope({ workingBytes: limit });
  const nodes = new BPlusTreeNodeCache(
    new BPlusTreeNodeStore(storage, new StorageKeyManager()),
    16,
    Math.min(limit, 4096),
    resources,
  );
  return {
    storage,
    resources,
    nodes,
    tree: new BPlusTree(nodes, { maxKeys: 4, maxNodeBytes: 2048 }),
  };
}
const encode = (value: string) => new TextEncoder().encode(value);
describe("B+tree batch resource admission", () => {
  it("coalesces concurrent unsignalled reads for one immutable page", async () => {
    let reads = 0,
      release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const node = { type: "leaf" as const, keys: ["01"], values: ["AQ=="] };
    const source = {
      async read() {
        reads++;
        await gate;
        return node;
      },
      async write() {
        return "unused";
      },
    };
    const cache = new BPlusTreeNodeCache(source);

    const first = cache.read("page"),
      second = cache.read("page");

    await Promise.resolve();
    expect(reads).toBe(1);
    release();
    expect(await first).toBe(node);
    expect(await second).toBe(node);
    cache.dispose();
  });

  it("rejects retained intermediate nodes before publication and releases reservations", async () => {
    const { storage, resources, nodes, tree } = fixture(1000);
    await expect(
      tree.batch(
        null,
        Array.from({ length: 20 }, (_, index) => ({
          type: "put" as const,
          key: encode(String(index)),
          value: encode("value"),
        })),
      ),
    ).rejects.toBeInstanceOf(ResourceExhaustedError);
    expect(storage.getMetrics().writes).toBe(0);
    expect(resources.metrics().current.workingBytes ?? 0).toBe(0);
    nodes.dispose();
    resources.close();
  });
  it("retains only the governed immutable cache after a successful flush", async () => {
    const { resources, nodes, tree } = fixture(100000);
    const root = await tree.batch(null, [
      { type: "put", key: encode("one"), value: encode("value") },
      { type: "put", key: encode("two"), value: encode("value") },
    ]);
    expect(root).not.toBeNull();
    expect(resources.metrics().current.workingBytes).toBe(nodes.getMetrics().bytes);
    nodes.dispose();
    expect(resources.metrics().current.workingBytes ?? 0).toBe(0);
    resources.close();
  });
});
