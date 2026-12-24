import type { IndexPageCodec } from "../../contracts/physical-codec.js";
import { decodeNode, encodeNode, MAX_NODE_BYTES, nodeSize } from "../json/page-format.js";
import type { BPlusTreeNode } from "../../../indexes/bptree/bptree-node.js";

export const classicJsonPages: IndexPageCodec = Object.freeze({
  maxBytes: MAX_NODE_BYTES,
  encode: encodeNode,
  decode: decodeNode,
  measure: nodeSize,
  keyRepresentation: { kind: "tree-default" as const },
  valueRepresentation: { kind: "tree-default" as const },
  cloneForStaging(node: BPlusTreeNode) {
    return JSON.parse(Buffer.from(this.encode(node)).toString("utf8")) as BPlusTreeNode;
  },
});
