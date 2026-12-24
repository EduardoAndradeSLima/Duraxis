import type { BPlusTreeOptions } from "../../../../indexes/bptree/bptree-node.js";

const MAX_KEYS = 32,
  DEFAULT_NODE_BYTES = 64 * 1024;

export function resolveClassicPagePolicy(
  options: BPlusTreeOptions = {},
  maxPageBytes = 1024 * 1024,
) {
  const maxKeys = options.maxKeys ?? MAX_KEYS;
  const maxNodeBytes = options.maxNodeBytes ?? DEFAULT_NODE_BYTES;

  if (!Number.isSafeInteger(maxKeys) || maxKeys < 3 || maxKeys > 4096)
    throw new Error("Invalid B+tree maximum key count");

  if (!Number.isSafeInteger(maxNodeBytes) || maxNodeBytes < 2048 || maxNodeBytes > maxPageBytes)
    throw new Error("Invalid B+tree page byte limit");

  return { maxKeys, maxNodeBytes };
}
