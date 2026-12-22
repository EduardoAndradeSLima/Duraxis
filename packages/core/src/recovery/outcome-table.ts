import type { StorageDriver } from "@duraxis/storage";
import { BPlusTree } from "../indexes/bptree/bptree.js";
import { BPlusTreeNodeCache } from "../indexes/bptree/bptree-node-cache.js";
import { BPlusTreeNodeStore } from "../indexes/bptree/bptree-node-store.js";
import type { ResourceScope } from "../resources/resource-manager.js";
import type { PhysicalStorageContext } from "../physical/contracts/physical-storage-context.js";

export type { DurableOutcome } from "../commit/metadata-models.js";
import type { DurableOutcome } from "../commit/metadata-models.js";

const encoder = new TextEncoder();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function assertTransactionId(id: string): void {
  if (typeof id != "string" || !UUID.test(id)) throw new Error("Invalid transaction ID");
}

export class OutcomeTable {
  private readonly cache: BPlusTreeNodeCache;
  private readonly tree: BPlusTree;

  public constructor(
    storage: StorageDriver,
    private readonly keys: PhysicalStorageContext,
    resources?: ResourceScope,
  ) {
    this.cache = new BPlusTreeNodeCache(
      new BPlusTreeNodeStore(storage, keys),
      64,
      1024 * 1024,
      resources,
      keys.physical.indexes,
    );

    this.tree = new BPlusTree(this.cache, {}, keys.physical.indexes);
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
          value: this.keys.physical.metadata.encodeOutcome(id, status),
        };
      }),
    );
  }

  public async status(root: string | null, id: string): Promise<DurableOutcome> {
    assertTransactionId(id);

    const value = await this.tree.get(root, encoder.encode(id));

    if (!value) return "unknown";

    return this.keys.physical.metadata.decodeOutcome(value, id);
  }

  public dispose(): void {
    this.cache.dispose();
  }
}
