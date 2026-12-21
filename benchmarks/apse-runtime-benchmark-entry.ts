import { createPhysicalStorage } from "../packages/core/src/physical/composition/physical-storage-factory.js";
import { BPlusTreeNodeStore } from "../packages/core/src/indexes/bptree/bptree-node-store.js";
import { BPlusTreeValidator } from "../packages/core/src/indexes/bptree/bptree-validator.js";
import type { DuraxisDatabaseOptions } from "../packages/core/src/database/duraxis-database.js";

export async function inspectPhysical(options: DuraxisDatabaseOptions) {
  const keys = createPhysicalStorage(options);
  try {
    const stored = await options.storage.get(keys.manifestKey);
    if (!stored) throw Error("Missing benchmark manifest");
    const manifest = keys.physical.metadata.decodeManifest(stored.data),
      nodes = new BPlusTreeNodeStore(options.storage, keys);
    const indexes = [];
    for (const [name, root] of [
      ["primary", manifest.primaryRoot],
      ...manifest.indexRoots,
    ] as const) {
      const strategy = keys.physical.indexes.forIndex?.(name) ?? keys.physical.indexes;
      const policy = (strategy.forRoot?.(root) ?? strategy).resolvePagePolicy();
      const validation = await new BPlusTreeValidator(
        nodes,
        undefined,
        undefined,
        strategy,
      ).validate(root);
      if (!validation.valid) throw Error(validation.errors.join("\n"));
      let pageBytes = 0,
        capacityBytes = 0;
      const pending = root ? [root] : [];
      while (pending.length) {
        const node = await nodes.read(pending.pop()!);
        pageBytes += strategy.pages.measure(node);
        capacityBytes +=
          node.type === "leaf"
            ? (policy.leafBytes ?? policy.maxNodeBytes)
            : (policy.internalBytes ?? policy.maxNodeBytes);
        if (node.type === "internal") pending.push(...node.children);
      }
      indexes.push({
        name,
        policy,
        ...validation,
        averageLeafEntries: validation.entryCount / Math.max(1, validation.leafCount),
        pageBytes,
        byteOccupancy: capacityBytes ? pageBytes / capacityBytes : 0,
      });
    }
    return { indexes };
  } finally {
    keys.physical.close?.();
  }
}
