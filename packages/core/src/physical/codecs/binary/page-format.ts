import { POLICY_BYTES, decodePagePolicy } from "./policy-format.js";
import type { IndexPageCodec } from "../../contracts/physical-codec.js";
import { BPlusTreeCapacityError, type BPlusTreeNode } from "../../../indexes/bptree/bptree-node.js";
import { validateNode } from "../../../indexes/bptree/bptree-keys.js";
import type { EncodedKey, EncodedValue } from "../../../indexes/bptree/bptree-node.js";
import { addBPlusTreeProfileCount as profile } from "../../../indexes/bptree/profile-counters.js";
import {
  BinaryReader,
  BinaryWriter,
  bounded,
  frame,
  stringSize,
  unframe,
  varintSize,
} from "./binary-format.js";

const MAX_PAGE_BYTES = 1024 * 1024;
const NODE_SUFFIX = "/adaptive/v1/indexes/nodes/";

function referencePrefix(children: readonly string[]): string | undefined {
  const first = children[0]!;
  const prefix = first.slice(0, -91);

  if (
    !prefix.endsWith(NODE_SUFFIX) ||
    Buffer.byteLength(prefix.slice(0, -NODE_SUFFIX.length)) > 256 ||
    !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/$/.test(prefix)
  )
    return undefined;

  return children.every(
    (key) => key.startsWith(prefix) && /^[A-Za-z0-9_-]{91}$/.test(key.slice(prefix.length)),
  )
    ? prefix
    : undefined;
}

function payloadSize(node: BPlusTreeNode): number {
  validateNode(node);

  const keys = node.keys as readonly unknown[];
  if (keys.some((key) => !(key instanceof Uint8Array)))
    throw new Error("APSE pages require binary B+tree keys");
  const values = node.type === "leaf" ? (node.values as readonly unknown[]) : undefined;
  if (values?.some((value) => !(value instanceof Uint8Array)))
    throw new Error("APSE pages require binary B+tree values");

  const binaryKeys = keys as readonly Uint8Array[];
  let size = 1 + varintSize(node.keys.length);

  for (const key of binaryKeys) {
    const length = key.length;
    size += varintSize(length) + length;
  }

  if (node.type === "leaf")
    for (const value of values as readonly Uint8Array[]) {
      const length = value.length;
      size += varintSize(length) + length;
    }
  else {
    const prefix = referencePrefix(node.children);

    size += 1;

    if (prefix) size += stringSize(prefix) + node.children.length * (48 + POLICY_BYTES);
    else for (const reference of node.children) size += stringSize(reference);
  }

  if (size + 48 > MAX_PAGE_BYTES) throw new BPlusTreeCapacityError();
  bounded(size + 48, MAX_PAGE_BYTES);

  return size;
}

export const adaptivePages: IndexPageCodec = Object.freeze({
  maxBytes: MAX_PAGE_BYTES,
  keyRepresentation: {
    kind: "encoded" as const,
    encode: encodeAdaptiveKey,
    decode: decodeAdaptiveKey,
  },
  valueRepresentation: {
    kind: "encoded" as const,
    encode: encodeAdaptiveValue,
    decode: decodeAdaptiveValue,
  },
  measure(node: BPlusTreeNode) {
    profile("pageMeasures");
    return payloadSize(node) + 48;
  },
  encode(node: BPlusTreeNode) {
    profile("pageEncodes");
    const writer = new BinaryWriter(payloadSize(node));

    writer.u8(node.type === "leaf" ? 0 : 1);
    writer.varint(node.keys.length);

    for (const key of node.keys as unknown as readonly Uint8Array[]) {
      writer.varint(key.length);
      writer.bytes(key as Uint8Array);
    }

    if (node.type === "leaf")
      for (const value of node.values as unknown as readonly Uint8Array[]) {
        writer.varint(value.length);
        writer.bytes(value as Uint8Array);
      }
    else {
      const prefix = referencePrefix(node.children);

      writer.u8(prefix ? 1 : 0);

      if (prefix) {
        writer.string(prefix);

        for (const key of node.children)
          writer.bytes(Buffer.from(key.slice(prefix.length), "base64url"));
      } else for (const reference of node.children) writer.string(reference);
    }

    return frame("DBP1", writer.finish());
  },
  decode(bytes: Uint8Array): BPlusTreeNode {
    profile("pageDecodes");
    bounded(bytes.length, MAX_PAGE_BYTES);

    const reader = new BinaryReader(unframe("DBP1", bytes));
    const type = reader.u8(),
      count = reader.varint(4096);

    if (type > 1) throw new Error("Invalid APSE page type");

    const keys: Uint8Array[] = [],
      values: Uint8Array[] = [],
      children: string[] = [];

    for (let i = 0; i < count; i++) keys.push(Uint8Array.from(reader.bytes(reader.varint(1024))));

    if (type === 0)
      for (let i = 0; i < count; i++)
        values.push(Uint8Array.from(reader.bytes(reader.varint(256 * 1024))));
    else {
      const mode = reader.u8();

      if (mode === 1) {
        const prefix = reader.string();

        for (let i = 0; i <= count; i++)
          children.push(
            prefix + Buffer.from(reader.bytes(48 + POLICY_BYTES)).toString("base64url"),
          );

        if (referencePrefix(children) !== prefix)
          throw new Error("Invalid APSE compact reference prefix");
      } else if (mode === 0) {
        for (let i = 0; i <= count; i++) children.push(reader.string());

        if (referencePrefix(children)) throw new Error("Noncanonical APSE page references");
      } else throw new Error("Invalid APSE page reference encoding");
    }

    reader.end();

    const node: BPlusTreeNode =
      type === 0
        ? ({ type: "leaf", keys, values } as unknown as BPlusTreeNode)
        : ({ type: "internal", keys, children } as unknown as BPlusTreeNode);

    validateNode(node);

    return node;
  },
  cloneForStaging(node: BPlusTreeNode): BPlusTreeNode {
    validateNode(node);
    return node.type === "leaf"
      ? { type: "leaf", keys: [...node.keys], values: [...node.values] }
      : { type: "internal", keys: [...node.keys], children: [...node.children] };
  },
});

export function encodeAdaptiveKey(key: Uint8Array): Uint8Array {
  if (!(key instanceof Uint8Array) || key.length === 0 || key.length > 1024)
    throw new Error("Invalid B+tree key");
  return Uint8Array.from(key);
}

export function decodeAdaptiveKey(key: EncodedKey): Uint8Array {
  const binary = key as unknown;
  if (!(binary instanceof Uint8Array) || binary.length === 0 || binary.length > 1024)
    throw new Error("Invalid binary B+tree key");
  return Uint8Array.from(binary);
}

export function encodeAdaptiveValue(value: Uint8Array): Uint8Array {
  if (!(value instanceof Uint8Array) || value.length > 256 * 1024)
    throw new Error("Invalid B+tree value");
  return Uint8Array.from(value);
}

export function decodeAdaptiveValue(value: EncodedValue): Uint8Array {
  const binary = value as unknown;
  if (!(binary instanceof Uint8Array) || binary.length > 256 * 1024)
    throw new Error("Invalid binary B+tree value");
  return Uint8Array.from(binary);
}
