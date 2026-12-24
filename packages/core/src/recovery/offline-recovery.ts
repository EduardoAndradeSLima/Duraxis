import { createPhysicalStorage } from "../physical/composition/physical-storage-factory.js";
import { readCommitRecord } from "../commit/commit-record.js";
import type { StorageDriver } from "@duraxis/storage";
import { StorageError } from "@duraxis/storage";
import { DuraxisDatabase, type DuraxisDatabaseOptions } from "../database/duraxis-database.js";
import type { PhysicalStorageContext } from "../physical/contracts/physical-storage-context.js";

import { BPlusTree } from "../indexes/bptree/bptree.js";
import { BPlusTreeNodeStore } from "../indexes/bptree/bptree-node-store.js";
import { BPlusTreeNodeCache } from "../indexes/bptree/bptree-node-cache.js";
import { BPlusTreeValidator } from "../indexes/bptree/bptree-validator.js";
import { OutcomeTable } from "./outcome-table.js";
import { OwnershipTables } from "../concurrency/ownership-tables.js";
import { inspectPhysicalComposition } from "../physical/shared/composition-identity.js";

export async function verifyOfflineRecovery(
  storage: StorageDriver,
  options: Omit<DuraxisDatabaseOptions, "storage"> = {},
  signal?: AbortSignal,
): Promise<void> {
  const namespaces = new Set<string>();
  const required = new Set<string>();
  let objects = 0;

  const inventory = storage.iterate ? storage.iterate("", { signal }) : await storage.list("");
  for await (const entry of inventory) {
    signal?.throwIfAborted();

    if (++objects > 100_000)
      throw new StorageError("Offline verification inventory limit exceeded", "RESOURCE_LIMIT");

    if (entry.key.endsWith("/manifest")) namespaces.add(entry.key.slice(0, -9));
    else if (entry.key.endsWith("/composition")) namespaces.add(entry.key.slice(0, -12));

    const managed =
      /^(.*)\/adaptive\/v1\/(?:objects\/|commits\/|indexes\/nodes\/|layouts\/|statistics$)/.exec(
        entry.key,
      ) ??
      /^(.*)\/(?:objects\/|commits\/|indexes\/nodes\/|statistics\/catalog-v1$)/.exec(entry.key);

    if (managed) required.add(managed[1]!);
  }

  if (objects && !namespaces.size)
    throw new StorageError("No database control head; reconstruction required", "CORRUPTION");

  for (const namespace of required)
    if (!namespaces.has(namespace))
      throw new StorageError(
        "Missing database control head; reconstruction required",
        "CORRUPTION",
      );

  for (const namespace of namespaces) {
    signal?.throwIfAborted();

    const keys = createPhysicalStorage({ ...options, namespace, storage });

    try {
      const engineIdentity = keys.physical.id;
      if (engineIdentity !== "classic-v1" && engineIdentity !== "adaptive-v1")
        throw new StorageError("Unsupported physical engine identity", "CORRUPTION");
      const inspection = await inspectPhysicalComposition(
        storage,
        keys.manifestKey,
        {
          engineIdentity,
          codecFormatIdentity: keys.physical.codec.formatIdentity,
        },
        keys.physical.metadata.maxManifestBytes,
      );
      if (inspection.kind !== "initialized")
        throw new StorageError(
          "Offline verification requires an initialized database; read-only admission will not initialize a namespace",
          "CORRUPTION",
        );
      const object = inspection.manifest;

      const head = keys.physical.metadata.decodeControlHead(object.data);
      const manifest = keys.physical.metadata.decodeManifest(object.data);

      const ownership = new OwnershipTables(storage, keys);

      const outcomes = new OutcomeTable(storage, keys);

      const cache = new BPlusTreeNodeCache(
        new BPlusTreeNodeStore(storage, keys),
        64,
        1024 * 1024,
        undefined,
        keys.physical.indexes,
      );

      const verificationStorage = readOnlySnapshotDriver(storage, keys.manifestKey, object);
      const database = new DuraxisDatabase({
        ...options,
        namespace,
        storage: verificationStorage,
      });

      try {
        if (
          (await ownership.entries(head.lockRoot, false, 1)).length ||
          (await ownership.hasActiveLease(head.leaseRoot))
        )
          throw new StorageError(
            "Outstanding transaction ownership; reconstruction and transaction reconciliation required",
            "CORRUPTION",
          );

        for (const root of [head.lockRoot, head.leaseRoot, head.outcomeRoot]) {
          const result = await new BPlusTreeValidator(
            cache,
            undefined,
            undefined,
            keys.physical.indexes,
          ).validate(root, { signal });

          if (!result.valid)
            throw new StorageError("Invalid transaction evidence tree", "CORRUPTION");
        }

        await database.verifyIntegrity({ signal });

        let checked = 0;

        for await (const entry of new BPlusTree(cache, {}, keys.physical.indexes).scan(
          head.outcomeRoot,
        )) {
          signal?.throwIfAborted();

          if (++checked > 100_000)
            throw new StorageError("Offline outcome verification limit exceeded", "RESOURCE_LIMIT");

          const id = new TextDecoder("utf-8", { fatal: true }).decode(entry.key);

          if ((await outcomes.status(head.outcomeRoot, id)) === "unknown")
            throw new StorageError("Unresolved transaction outcome", "CORRUPTION");
        }

        let cursor = manifest.commitHead;

        checked = 0;

        while (cursor) {
          signal?.throwIfAborted();

          if (++checked > 100_000)
            throw new StorageError("Offline history verification limit exceeded", "RESOURCE_LIMIT");

          const record = await readCommitRecord(storage, keys, cursor);

          if ((await outcomes.status(head.outcomeRoot, record.transactionId)) !== "committed")
            throw new StorageError("Commit history lacks committed outcome evidence", "CORRUPTION");

          cursor = record.previous;
        }

        if ((await storage.get(keys.manifestKey))?.version !== object.version)
          throw new StorageError(
            "Control head changed during offline verification",
            "OWNERSHIP_CONFLICT",
          );
      } finally {
        ownership.dispose();
        outcomes.dispose();
        cache.dispose();

        await database.close();
      }
    } finally {
      keys.physical.close?.();
    }
  }
}

function readOnlySnapshotDriver(
  storage: StorageDriver,
  manifestKey: string,
  inspected: { readonly data: Uint8Array; readonly version: string },
): StorageDriver {
  return new Proxy(storage, {
    get(target, property) {
      if (property === "get")
        return async (key: string, options?: Parameters<StorageDriver["get"]>[1]) => {
          const value = await target.get(key, options);
          if (
            key === manifestKey &&
            (value?.version !== inspected.version ||
              !value ||
              value.data.byteLength !== inspected.data.byteLength ||
              value.data.some((byte, index) => byte !== inspected.data[index]))
          )
            throw new StorageError(
              "Control head changed during offline verification",
              "OWNERSHIP_CONFLICT",
            );
          return value;
        };
      if (property === "put" || property === "delete")
        return () => {
          throw new StorageError(
            "Offline verification attempted to mutate storage",
            "OWNERSHIP_CONFLICT",
          );
        };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
