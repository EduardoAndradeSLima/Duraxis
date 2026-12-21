import { TraversalBudget, type TraversalOptions } from "../resources/traversal-budget.js";
import type { ResourceScope } from "../resources/resource-manager.js";
import { BPlusTreeNodeCache } from "./bptree/bptree-node-cache.js";
import { primaryIdentity } from "../generation/primary-key.js";
import type { StorageDriver } from "@duraxis/storage";

import {
  parseRecordKey,
  indexedValue,
  indexFields,
  fieldDefinition,
  indexId,
} from "../catalog/collection-schema-model.js";
import type { Manifest } from "../commit/metadata-models.js";
import { encodeSecondaryKey } from "./index-key.js";
import { PrimaryIndex } from "./primary/primary-index.js";
import { BPlusTree } from "./bptree/bptree.js";
import { BPlusTreeNodeStore } from "./bptree/bptree-node-store.js";
import { BPlusTreeValidator } from "./bptree/bptree-validator.js";
import type { PhysicalStorageContext } from "../physical/contracts/physical-storage-context.js";

const decoder = new TextDecoder();

export class IndexConsistencyChecker {
  private readonly primary: PrimaryIndex;
  private readonly nodes: BPlusTreeNodeStore;

  public constructor(
    private readonly storage: StorageDriver,
    private readonly keys: PhysicalStorageContext,
  ) {
    this.primary = new PrimaryIndex(storage, keys);
    this.nodes = new BPlusTreeNodeStore(storage, keys);
  }

  public async verify(
    manifest: Manifest,
    options: TraversalOptions = {},
    resources?: ResourceScope,
  ): Promise<number> {
    const budget = new TraversalBudget(this.storage, options, resources);
    const checker = new IndexConsistencyChecker(budget.storage, this.keys);

    try {
      return await checker.verifyBounded(manifest, budget);
    } finally {
      budget.close();
    }
  }

  private async verifyBounded(manifest: Manifest, budget: TraversalBudget): Promise<number> {
    const roots = [manifest.primaryRoot, ...manifest.indexRoots.values()].filter(
      (root): root is string => typeof root == "string",
    );

    const validator = new BPlusTreeValidator(
      this.nodes,
      undefined,
      undefined,
      this.keys.physical.indexes,
    );

    for (const root of roots) {
      const result = await validator.validate(root, { signal: budget.signal }, budget.resources);
      if (!result.valid) throw new Error(`Invalid index tree ${root}: ${result.errors.join("; ")}`);
    }

    const cache = new BPlusTreeNodeCache(
      this.nodes,
      128,
      2 * 1024 * 1024,
      budget.resources,
      this.keys.physical.indexes,
    );
    const tree = new BPlusTree(cache, {}, this.keys.physical.indexes);

    let checked = 0;

    for (const [collection, schema] of manifest.catalog)
      for (const index of schema.indexes) {
        const name = indexId(collection, index.name);

        if (!manifest.indexRoots.has(name)) throw new Error(`Missing index metadata: ${name}`);

        let expected = 0;

        for await (const record of this.primary.scanReferences(manifest.primaryRoot ?? null)) {
          budget.check();

          const parsed = parseRecordKey(record.key);

          if (!parsed || parsed.collection != collection) continue;

          const document = this.keys.physical.records.decode(
            await this.primary.readObject(record.ref, { document: true }),
          );

          const values = [];
          let missing = false;

          for (const part of indexFields(index)) {
            const value = indexedValue(
              document,
              part.field,
              fieldDefinition(schema, part.field),
              parsed.id,
            );

            if (value === undefined) {
              missing = true;
              break;
            }

            values.push(value);
          }

          if (missing) continue;

          const key = encodeSecondaryKey(
            values,
            index.unique ? undefined : parsed.id,
            indexFields(index).map((part) => part.order),
          );

          const actual = await tree.get(manifest.indexRoots.get(name)!, key);
          if (!actual || decoder.decode(actual) != primaryIdentity(parsed.id))
            throw new Error(`Index entry mismatch: ${name}`);
          expected++;
        }

        let actual = 0;
        for await (const _entry of tree.scan(manifest.indexRoots.get(name)!, {
          signal: budget.signal,
        })) {
          budget.check();
          actual++;
        }

        if (actual != expected) throw new Error(`Index cardinality mismatch: ${name}`);

        checked++;
      }

    return checked;
  }
}
