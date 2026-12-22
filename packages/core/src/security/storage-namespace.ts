import { assertStorageKey } from "@duraxis/storage";
export function storageNamespace(namespace = "__duraxis/v1") {
  if (
    typeof namespace != "string" ||
    Buffer.byteLength(namespace) > 256 ||
    !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(namespace)
  )
    throw new Error("Invalid Duraxis storage namespace");

  return Object.freeze({
    namespace,
    validateLogicalKey(key: string): void {
      assertStorageKey(key);

      if (key == "__duraxis" || key.startsWith("__duraxis/"))
        throw new Error("Reserved Duraxis logical key namespace");
    },

    validateIndexEntryKey(key: string): void {
      if (/^__duraxis\/metadata\/[a-z][a-z0-9-]{0,63}$/.test(key)) return;
      this.validateLogicalKey(key);
    },
  });
}
