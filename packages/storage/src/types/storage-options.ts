import { StorageError } from "../errors/storage.error.js";

export type WriteCondition =
  | {
      readonly type: "if-absent";
    }
  | {
      readonly type: "if-version";
      readonly version: string;
    };

export interface WriteOptions {
  readonly condition: WriteCondition;
}

export interface DeleteOptions {
  readonly condition: WriteCondition;
}

export function assertWriteCondition(value: unknown): asserts value is WriteCondition {
  if (
    !value ||
    typeof value != "object" ||
    !("type" in value) ||
    (value.type != "if-absent" && value.type != "if-version") ||
    (value.type == "if-version" &&
      (!("version" in value) || typeof value.version != "string" || !value.version.length))
  )
    throw new StorageError("A valid conditional mutation is required", "INVALID_KEY");
}

export function captureWriteCondition(value: unknown): WriteCondition {
  if (!value || typeof value !== "object")
    throw new StorageError("A valid conditional mutation is required", "INVALID_KEY");

  const fields = value as { type?: unknown; version?: unknown };

  const type = fields.type;
  const captured = type === "if-absent" ? { type } : { type, version: fields.version };

  assertWriteCondition(captured);

  return captured;
}

export function assertStorageData(value: unknown): asserts value is Uint8Array {
  if (!(value instanceof Uint8Array)) throw new TypeError("Storage data must be a Uint8Array");

  if (arrayBuffer.call(value) instanceof SharedArrayBuffer)
    throw new TypeError("SharedArrayBuffer storage inputs are unsupported");
}

const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);

const arrayBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")!.get!;
const byteOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset")!.get!;
const byteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")!.get!;

export function storageDataView(value: unknown): Uint8Array {
  assertStorageData(value);
  return new Uint8Array(arrayBuffer.call(value), byteOffset.call(value), byteLength.call(value));
}
