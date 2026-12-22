import { resolveClassicPagePolicy } from "../policies/page-policy.js";
import type { IndexPageCodec } from "../../../contracts/index-storage-strategy.js";

export function createClassicIndexes(pages: IndexPageCodec) {
  return Object.freeze({
    pages,
    resolvePagePolicy: (options = {}) => resolveClassicPagePolicy(options, pages.maxBytes),
  });
}
