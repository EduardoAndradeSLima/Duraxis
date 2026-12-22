import type { StorageDriver, WriteResult } from "@duraxis/storage";
import type { PhysicalStorageContext } from "../physical/contracts/physical-storage-context.js";
import { type AtomicControlHead } from "./metadata-models.js";

export function publishControlHead(
  storage: StorageDriver,
  keys: PhysicalStorageContext,
  head: AtomicControlHead,
  expectedVersion: string | null,
): Promise<WriteResult> {
  return storage.put(keys.manifestKey, keys.physical.metadata.encodeControlHead(head), {
    condition:
      expectedVersion === null
        ? { type: "if-absent" }
        : { type: "if-version", version: expectedVersion },
  });
}
