import type { StorageDriver } from "@duraxis/storage";
import type { PhysicalStorageContext } from "../physical/contracts/physical-storage-context.js";
import type { CommitRecord } from "./metadata-models.js";

export async function readCommitRecord(
  storage: StorageDriver,
  keys: PhysicalStorageContext,
  key: string,
): Promise<CommitRecord> {
  keys.physical.references.validateCommitKey(key);

  const object = await storage.get(key, { maxBytes: 2048 });

  if (!object) throw new Error(`Missing commit record: ${key}`);

  keys.physical.references.verifyCommit(key, object.data);

  return keys.physical.metadata.decodeCommitRecord(object.data, key);
}
