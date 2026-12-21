import type {
  IndexStorageStrategy,
  IndexPagePolicy,
} from "../../contracts/index-storage-strategy.js";
import type { IndexPageCodec } from "../../contracts/index-storage-strategy.js";
import type { BPlusTreeOptions } from "../../../indexes/bptree/bptree-node.js";

export function createAdaptiveIndexStrategy(
  policy: IndexPagePolicy,
  pages: IndexPageCodec,
): IndexStorageStrategy {
  if (
    !Number.isSafeInteger(policy.maxKeys) ||
    !Number.isSafeInteger(policy.maxNodeBytes) ||
    policy.maxKeys < 3 ||
    policy.maxKeys > 4096 ||
    policy.maxNodeBytes < 256 ||
    policy.maxNodeBytes > pages.maxBytes
  )
    throw new Error("Invalid APSE fixed page policy");

  const captured = Object.freeze({ ...policy });

  return Object.freeze({
    pages,
    resolvePagePolicy(options: BPlusTreeOptions = {}) {
      if (
        (options.maxKeys !== undefined && options.maxKeys !== captured.maxKeys) ||
        (options.maxNodeBytes !== undefined && options.maxNodeBytes !== captured.maxNodeBytes)
      )
        throw new Error("APSE page policy override conflicts with root policy");

      return captured;
    },
  });
}
