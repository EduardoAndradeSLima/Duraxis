import { expect, it } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { BPlusTree } from "../bptree/bptree.js";
import { BPlusTreeValidator } from "../bptree/bptree-validator.js";
import { BPlusTreeNodeStore } from "../bptree/bptree-node-store.js";
import type { BPlusTreeNode, BPlusTreeNodeIO } from "../bptree/bptree-node.js";
import { StorageKeyManager } from "../../security/storage-key-manager.js";
import { ResourceExhaustedError } from "../../resources/resource-manager.js";
const encode = (s: string) => new TextEncoder().encode(s);
const decode = (b: Uint8Array) => new TextDecoder().decode(b);

it.each(Array.from({ length: 16 }, (_, i) => 0x9e3779b9 ^ (i + 1)))(
  "differential tree operations, splits and merges (seed %i)",
  async (seed) => {
    let state = seed >>> 0;
    const random = () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return state >>> 0;
    };
    const storage = new MemoryStorageDriver();
    const nodes = new BPlusTreeNodeStore(storage, new StorageKeyManager());
    const options = { maxKeys: 3 + (random() % 6), maxNodeBytes: 2048 + 1024 * (random() % 3) };
    const tree = new BPlusTree(nodes, options);
    const validator = new BPlusTreeValidator(nodes, options.maxKeys, options.maxNodeBytes);
    const model = new Map<string, string>();
    let root: string | null = null;
    for (let step = 0; step < 400; step++) {
      const key = String(random() % 100).padStart(4, "0");
      if (random() % 3 == 0) {
        root = await tree.delete(root, encode(key));
        model.delete(key);
      } else {
        const value = `${step}:` + "x".repeat(random() % 160);
        root = await tree.put(root, encode(key), encode(value));
        model.set(key, value);
      }
      if (step % 25 != 0) continue;
      const expected = [...model].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const report = await validator.validate(root);
      expect(report.errors, `seed ${seed} step ${step}`).toEqual([]);
      expect(report.entryCount).toBe(model.size);
      const entries: Array<[string, string]> = [];
      for await (const entry of tree.scan(root))
        entries.push([decode(entry.key), decode(entry.value)]);
      expect(entries).toEqual(expected);
      const lower = String(random() % 100).padStart(4, "0");
      const actual: Array<[string, string]> = [];
      for await (const entry of tree.scan(root, {
        gte: encode(lower),
        direction: "DESC",
        limit: 7,
      }))
        actual.push([decode(entry.key), decode(entry.value)]);
      expect(actual).toEqual(
        expected
          .filter(([key]) => key >= lower)
          .reverse()
          .slice(0, 7),
      );
      const found = await tree.get(root, encode(key));
      expect(found == null ? null : decode(found)).toBe(model.get(key) ?? null);
    }
    // Delete existing keys in randomized order to force actual merges and root collapse.
    const remaining = [...model.keys()];
    while (remaining.length) {
      const [key] = remaining.splice(random() % remaining.length, 1);
      root = await tree.delete(root, encode(key!));
      model.delete(key!);
      expect((await validator.validate(root)).errors).toEqual([]);
    }
    expect(root).toBeNull();
  },
);

function raw(values: Record<string, BPlusTreeNode>): BPlusTreeNodeIO {
  return {
    read: async (ref) => {
      if (!values[ref]) throw new Error("missing");
      return values[ref]!;
    },
    write: async () => {
      throw new Error("read only");
    },
  };
}
const leaf = (key: string): BPlusTreeNode => ({ type: "leaf", keys: [key], values: ["YQ=="] });
it.each([
  {
    name: "ordering",
    nodes: { root: { type: "leaf", keys: ["02", "01"], values: ["YQ==", "YQ=="] } },
  },
  {
    name: "child count",
    nodes: { root: { type: "internal", keys: ["02"], children: ["a"] }, a: leaf("01") },
  },
  {
    name: "cycle",
    nodes: { root: { type: "internal", keys: ["02"], children: ["root", "a"] }, a: leaf("02") },
  },
  {
    name: "duplicate",
    nodes: { root: { type: "internal", keys: ["02"], children: ["a", "a"] }, a: leaf("01") },
  },
  {
    name: "separator",
    nodes: {
      root: { type: "internal", keys: ["03"], children: ["a", "b"] },
      a: leaf("01"),
      b: leaf("02"),
    },
  },
  {
    name: "missing",
    nodes: { root: { type: "internal", keys: ["02"], children: ["a", "b"] }, a: leaf("01") },
  },
] as const)("detects $name corruption", async ({ nodes }) => {
  const result = await new BPlusTreeValidator(raw(nodes as Record<string, BPlusTreeNode>)).validate(
    "root",
  );
  expect(result.valid).toBe(false);
  expect(result.errors.length).toBeGreaterThan(0);
});

it("bounds traversal work and propagates exhausted resources and cancellation", async () => {
  const nodes = raw({
    root: { type: "internal", keys: ["02"], children: ["a", "b"] },
    a: leaf("01"),
    b: leaf("02"),
  });
  const validator = new BPlusTreeValidator(nodes);
  for (const options of [
    { maxReferences: 1 },
    { maxReads: 1 },
    { maxWorkingBytes: 128 },
    { maxReadBytes: 1 },
    { maxDepth: 1 },
  ]) {
    await expect(validator.validate("root", options)).rejects.toBeInstanceOf(
      ResourceExhaustedError,
    );
    await expect(validator.reachableNodes("root", options)).rejects.toBeInstanceOf(
      ResourceExhaustedError,
    );
  }
  const controller = new AbortController();
  controller.abort(new Error("stop tree validation"));
  await expect(validator.validate("root", { signal: controller.signal })).rejects.toThrow(
    "stop tree validation",
  );
  const exhausted: BPlusTreeNodeIO = {
    ...nodes,
    read: async () => {
      throw new ResourceExhaustedError("injected", 1);
    },
  };
  await expect(new BPlusTreeValidator(exhausted).validate("root")).rejects.toBeInstanceOf(
    ResourceExhaustedError,
  );
});
