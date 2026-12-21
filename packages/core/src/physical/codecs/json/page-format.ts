import type { BPlusTreeNode } from "../../../indexes/bptree/bptree-node.js";
import { validateNode } from "../../../indexes/bptree/bptree-keys.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export const MAX_NODE_BYTES = 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function encodeNode(node: BPlusTreeNode): Uint8Array {
  validateNode(node);

  if (
    node.keys.some((key) => typeof key !== "string") ||
    (node.type === "leaf" && node.values.some((value) => typeof value !== "string"))
  )
    throw new Error("Classic B+tree pages require textual keys and values");

  const bytes = encoder.encode(
    JSON.stringify({ ...node, identity: "duraxis.stable.bptree", format: 1 }),
  );

  if (bytes.length > MAX_NODE_BYTES) throw new Error("B+tree node exceeds codec size limit");

  return bytes;
}

export function nodeSize(node: BPlusTreeNode): number {
  return encodeNode(node).byteLength;
}

export function decodeNode(bytes: Uint8Array): BPlusTreeNode {
  if (bytes.byteLength > MAX_NODE_BYTES) throw new Error("B+tree node exceeds codec size limit");

  const value: unknown = JSON.parse(decoder.decode(bytes));

  if (
    !isRecord(value) ||
    value.identity !== "duraxis.stable.bptree" ||
    value.format !== 1 ||
    !Array.isArray(value.keys) ||
    !value.keys.every((key) => typeof key == "string")
  )
    throw new Error("Invalid B+tree node");

  if (value.type == "leaf") {
    if (
      Object.keys(value).sort().join() != "format,identity,keys,type,values" ||
      !Array.isArray(value.values) ||
      !value.values.every((v) => typeof v == "string")
    )
      throw new Error("Invalid B+tree leaf");

    const node: BPlusTreeNode = {
      type: "leaf",
      keys: value.keys as string[],
      values: value.values as string[],
    };

    validateNode(node);
    return node;
  }

  if (value.type == "internal") {
    if (
      Object.keys(value).sort().join() != "children,format,identity,keys,type" ||
      !Array.isArray(value.children) ||
      !value.children.every((v) => typeof v == "string")
    )
      throw new Error("Invalid B+tree internal node");

    const node: BPlusTreeNode = {
      type: "internal",
      keys: value.keys as string[],
      children: value.children as string[],
    };

    validateNode(node);
    return node;
  }

  throw new Error("Unknown B+tree node type");
}
