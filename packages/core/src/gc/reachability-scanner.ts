import type { StorageKeyManager } from "../security/storage-key-manager.js";
import {
  normalizePhysicalStorage,
  type PublicStorageContext,
} from "../physical/public-boundary.js";
import { TraversalBudget, type TraversalOptions } from "../resources/traversal-budget.js";
import type { StorageDriver } from "@duraxis/storage";

import type { Snapshot } from "../commit/metadata-models.js";
import type { PhysicalStorageContext } from "../physical/contracts/physical-storage-context.js";
import { BPlusTreeNodeStore } from "../indexes/bptree/bptree-node-store.js";
import { PrimaryIndex } from "../indexes/primary/primary-index.js";
import { ResourceExhaustedError, estimateBytes } from "../resources/resource-manager.js";

export interface ReachabilityOptions extends TraversalOptions {
  readonly maxReferences?: number;
  readonly maxBytes?: number;
  readonly signal?: AbortSignal;
}

const MAX_REFERENCES = 100_000;
const MAX_BYTES = 32 * 1024 * 1024;

export interface ReachabilityScanner {
  scan(snapshot: Snapshot, options?: ReachabilityOptions): Promise<ReadonlySet<string>>;
}

export class ManifestReachabilityScanner implements ReachabilityScanner {
  private readonly keys: PhysicalStorageContext;

  constructor(keys: StorageKeyManager, storage: StorageDriver);

  /** @internal */
  constructor(keys: PublicStorageContext, storage: StorageDriver);

  public constructor(
    keys: PublicStorageContext,
    private readonly storage: StorageDriver,
  ) {
    keys = normalizePhysicalStorage(keys);

    this.keys = keys;
  }

  public async scan(
    snapshot: Snapshot,
    options: ReachabilityOptions = {},
  ): Promise<ReadonlySet<string>> {
    const maximum = options.maxReferences ?? MAX_REFERENCES;

    const budget = new TraversalBudget(this.storage, {
      ...options,
      maxWorkingBytes: options.maxBytes ?? options.maxWorkingBytes,
    });

    try {
      const nodes = new BPlusTreeNodeStore(budget.storage, this.keys);
      const primary = new PrimaryIndex(budget.storage, this.keys);
      const maxBytes = options.maxBytes ?? MAX_BYTES;

      const reachable = new Set<string>();

      let bytes = 0;

      const add = (ref: string, depth = 0) => {
        if (reachable.has(ref)) return;

        const size = ref.length * 2 + 64;

        if (reachable.size >= maximum || bytes + size > maxBytes)
          throw new ResourceExhaustedError("gcReachability", maxBytes);

        budget.reference(ref, depth);
        bytes += size;
        reachable.add(ref);
      };

      const path = new Set<string>();

      const visit = async (ref: string, depth: number): Promise<void> => {
        budget.check();

        if (path.has(ref)) throw new Error("Invalid B+tree cycle during reachability scan");

        if (reachable.has(ref)) return;

        this.keys.physical.references.validateIndexNodeKey(ref);
        add(ref, depth);
        path.add(ref);

        try {
          const node = await nodes.read(ref);

          const held = budget.resources.reserve({ workingBytes: estimateBytes(node) });
          try {
            if (node.type == "internal")
              for (const child of node.children) await visit(child, depth + 1);
          } finally {
            held.release();
          }
        } finally {
          path.delete(ref);
        }
      };

      const control = await budget.storage.get(this.keys.manifestKey);

      if (control) {
        const head = this.keys.physical.metadata.decodeControlHead(control.data);

        if (head.lockRoot) await visit(head.lockRoot, 0);
        if (head.leaseRoot) await visit(head.leaseRoot, 0);
        if (head.outcomeRoot) await visit(head.outcomeRoot, 0);
      }

      if (snapshot.manifest.primaryRoot) await visit(snapshot.manifest.primaryRoot, 0);
      for (const reference of snapshot.manifest.physicalLayouts?.values() ?? []) add(reference);

      for (const root of snapshot.manifest.indexRoots.values()) if (root) await visit(root, 0);

      for await (const entry of primary.scanReferences(snapshot.manifest.primaryRoot, {
        signal: budget.signal,
      })) {
        budget.check();

        add(entry.ref);

        for (const reference of this.keys.physical.records.referencedLayouts?.(entry.ref) ?? [])
          add(reference);
      }

      return reachable;
    } finally {
      budget.close();
    }
  }
}
