import type { StorageDriver } from "@duraxis/storage";
import { BPlusTree } from "../indexes/bptree/bptree.js";
import { BPlusTreeNodeCache } from "../indexes/bptree/bptree-node-cache.js";
import { BPlusTreeNodeStore } from "../indexes/bptree/bptree-node-store.js";
import type { ResourceScope } from "../resources/resource-manager.js";
import type { StorageKeyManager } from "../security/storage-key-manager.js";

export type DurableOutcome = "committed" | "not_committed" | "unknown";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function assertTransactionId(id: string): void {
  if (typeof id != "string" || !UUID.test(id)) throw new Error("Invalid transaction ID");
}

/** Immutable COW evidence. Only the root in the authoritative head establishes publication. */
export class OutcomeTable {
  private readonly cache: BPlusTreeNodeCache;
  private readonly tree: BPlusTree;
  public constructor(storage: StorageDriver, keys: StorageKeyManager, resources?: ResourceScope) {
    this.cache = new BPlusTreeNodeCache(
      new BPlusTreeNodeStore(storage, keys),
      64,
      1024 * 1024,
      resources,
    );
    this.tree = new BPlusTree(this.cache);
  }

  public async record(root: string | null, id: string): Promise<string | null> {
    return this.recordMany(root, [{ id, status: "committed" }]);
  }

  public async recordMany(
    root: string | null,
    records: readonly { id: string; status: Exclude<DurableOutcome, "unknown"> }[],
  ): Promise<string | null> {
    return this.tree.batch(
      root,
      records.map(({ id, status }) => {
        assertTransactionId(id);
        return {
          type: "put" as const,
          key: encoder.encode(id),
          value: encoder.encode(`${status}|${id}`),
        };
      }),
    );
  }

  public async status(root: string | null, id: string): Promise<DurableOutcome> {
    assertTransactionId(id);
    const value = await this.tree.get(root, encoder.encode(id));
    if (!value) return "unknown";
    const result = decoder.decode(value);
    if (result === `committed|${id}`) return "committed";
    if (result === `not_committed|${id}`) return "not_committed";
    throw new Error("Transaction outcome identity mismatch");
  }

  public dispose(): void {
    this.cache.dispose();
  }
}
