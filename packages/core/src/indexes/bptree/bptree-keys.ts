import type { BPlusTreeNode, EncodedKey, EncodedValue } from "./bptree-node.js";
import { addBPlusTreeProfileCount as profile } from "./profile-counters.js";
export const MAX_KEY_BYTES = 1024;
export const MAX_VALUE_BYTES = 256 * 1024;
export const MAX_NODE_KEYS = 4096;
export function encodeIndexKey(key: Uint8Array): EncodedKey {
  if (!(key instanceof Uint8Array) || key.length == 0 || key.length > MAX_KEY_BYTES)
    throw new Error("Invalid B+tree key");
  profile("hexEncodes");
  profile("bufferAllocations");
  profile("bufferAllocatedBytes", key.length);
  return Buffer.from(key).toString("hex");
}

export function decodeIndexKey(value: EncodedKey): Uint8Array {
  if (
    typeof value != "string" ||
    value.length == 0 ||
    value.length % 2 != 0 ||
    value.length > MAX_KEY_BYTES * 2 ||
    !/^[0-9a-f]+$/.test(value)
  )
    throw new Error("Invalid encoded B+tree key");

  profile("hexDecodes");
  profile("bufferAllocations", 2);
  profile("bufferAllocatedBytes", value.length);
  profile("copiedBytes", value.length / 2);
  return Uint8Array.from(Buffer.from(value, "hex"));
}

export function encodeIndexValue(value: Uint8Array): string {
  if (!(value instanceof Uint8Array) || value.length > MAX_VALUE_BYTES)
    throw new Error("Invalid B+tree value");

  profile("base64Encodes");
  profile("bufferAllocations");
  profile("bufferAllocatedBytes", value.length);
  return Buffer.from(value).toString("base64");
}

export function decodeIndexValue(value: string): Uint8Array {
  if (typeof value != "string" || value.length > Math.ceil(MAX_VALUE_BYTES / 3) * 4)
    throw new Error("Invalid encoded B+tree value");

  profile("base64Decodes");
  profile("bufferAllocations");
  profile("bufferAllocatedBytes", Math.ceil((value.length * 3) / 4));
  const bytes = Buffer.from(value, "base64");

  if (bytes.length > MAX_VALUE_BYTES || bytes.toString("base64") != value)
    throw new Error("Invalid encoded B+tree value");

  profile("bufferAllocations");
  profile("bufferAllocatedBytes", bytes.length);
  profile("copiedBytes", bytes.length);
  return Uint8Array.from(bytes);
}

export function compareKeys(a: EncodedKey, b: EncodedKey): number {
  const left = a as unknown,
    right = b as unknown;
  if (typeof left === "string" && typeof right === "string")
    return left < right ? -1 : left > right ? 1 : 0;
  if (!(left instanceof Uint8Array) || !(right instanceof Uint8Array))
    throw new Error("Inconsistent B+tree key representation");

  const length = Math.min(left.length, right.length);

  for (let i = 0; i < length; i++) if (left[i] !== right[i]) return left[i]! < right[i]! ? -1 : 1;

  return left.length < right.length ? -1 : left.length > right.length ? 1 : 0;
}

export function equalKeys(a: EncodedKey, b: EncodedKey): boolean {
  return compareKeys(a, b) === 0;
}

export function equalValues(a: EncodedValue, b: EncodedValue): boolean {
  const left = a as unknown,
    right = b as unknown;
  if (typeof left === "string" && typeof right === "string") return left === right;
  if (
    !(left instanceof Uint8Array) ||
    !(right instanceof Uint8Array) ||
    left.length !== right.length
  )
    return false;

  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
  return true;
}

export function validateEncodedKey(key: EncodedKey): void {
  if (typeof key === "string") {
    decodeIndexKey(key);
    return;
  }

  const binary = key as unknown;
  if (!(binary instanceof Uint8Array) || binary.length === 0 || binary.length > MAX_KEY_BYTES)
    throw new Error("Invalid binary B+tree key");
}

export function validateEncodedValue(value: EncodedValue): void {
  if (typeof value === "string") {
    decodeIndexValue(value);
    return;
  }

  const binary = value as unknown;
  if (!(binary instanceof Uint8Array) || binary.length > MAX_VALUE_BYTES)
    throw new Error("Invalid binary B+tree value");
}

export function lowerBound(keys: readonly EncodedKey[], key: EncodedKey): number {
  let low = 0;
  let high = keys.length;

  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);

    if (compareKeys(keys[mid]!, key) < 0) low = mid + 1;
    else high = mid;
  }

  return low;
}

export function upperBound(keys: readonly EncodedKey[], key: EncodedKey): number {
  let low = 0;
  let high = keys.length;

  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (compareKeys(keys[mid]!, key) <= 0) low = mid + 1;
    else high = mid;
  }

  return low;
}

export function validateNode(node: BPlusTreeNode): void {
  profile("nodeValidations");
  profile("validatedKeys", node.keys.length);
  if (node.keys.length > MAX_NODE_KEYS) throw new Error("Too many B+tree keys");

  for (const key of node.keys) validateEncodedKey(key);

  for (let i = 1; i < node.keys.length; i++)
    if (compareKeys(node.keys[i - 1]!, node.keys[i]!) >= 0)
      throw new Error("B+tree keys must be strictly increasing");

  if (node.type == "leaf") {
    if (node.keys.length != node.values.length) throw new Error("Invalid B+tree leaf value count");

    profile("validatedValues", node.values.length);
    for (const value of node.values) validateEncodedValue(value);

    return;
  }

  if (node.type == "internal") {
    if (node.children.length != node.keys.length + 1) throw new Error("Invalid B+tree child count");

    if (node.children.some((ref) => typeof ref != "string" || !ref))
      throw new Error("Invalid B+tree child reference");

    return;
  }

  throw new Error("Unknown B+tree node type");
}
