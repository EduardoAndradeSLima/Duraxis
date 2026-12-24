import { createPhysicalStorage } from "./composition/physical-storage-factory.js";
import type { PhysicalStorageContext } from "./contracts/physical-storage-context.js";
import type { StorageKeyManager } from "../security/storage-key-manager.js";

export type PublicStorageContext = PhysicalStorageContext | StorageKeyManager;

export function normalizePhysicalStorage(keys: PublicStorageContext): PhysicalStorageContext {
  if (!keys || !("physical" in keys)) {
    if (!keys || typeof keys.namespace !== "string")
      throw new Error("Missing physical storage context");

    return createPhysicalStorage({ namespace: keys.namespace });
  }

  if (!keys.physical) throw new Error("Missing physical storage context");

  return keys;
}

export function standalonePhysicalStorage(): PhysicalStorageContext {
  return createPhysicalStorage({});
}

export function standaloneIndexes() {
  return standalonePhysicalStorage().physical.indexes;
}
