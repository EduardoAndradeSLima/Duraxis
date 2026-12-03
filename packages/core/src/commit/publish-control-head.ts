import type { StorageDriver, WriteResult } from "@duraxis/storage";
import type { StorageKeyManager } from "../security/storage-key-manager.js";
import { encodeControlHead, type AtomicControlHead } from "./manifest.js";

export function publishControlHead(
  storage: StorageDriver,
  keys: StorageKeyManager,
  head: AtomicControlHead,
  expectedVersion: string | null,
): Promise<WriteResult> {
  return storage.put(keys.manifestKey, encodeControlHead(head, keys), {
    condition:
      expectedVersion === null
        ? { type: "if-absent" }
        : { type: "if-version", version: expectedVersion },
  });
}
