import type { StorageDriver } from "../contracts/storage-driver.interface.js";

export type BuiltInStorageDriverName = "memory" | "disk" | "s3";

const officialDrivers = new WeakMap<object, BuiltInStorageDriverName>();

/** @internal Called only by the official driver implementations during construction/open. */
export function registerBuiltInStorageDriver(
  driver: StorageDriver,
  name: BuiltInStorageDriverName,
): void {
  officialDrivers.set(driver, name);
}

/** @internal Identity is instance-based; capability metadata is not provenance. */
export function builtInStorageDriverName(
  driver: StorageDriver,
): BuiltInStorageDriverName | undefined {
  return officialDrivers.get(driver);
}
