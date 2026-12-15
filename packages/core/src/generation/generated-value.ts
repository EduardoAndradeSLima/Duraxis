import { randomBytes, randomUUID } from "node:crypto";
import { types } from "node:util";
import {
  DEFAULT_RESOURCE_LIMITS,
  ResourceExhaustedError,
  type ResourceLimits,
  type ResourceScope,
  estimateBytes,
} from "../resources/resource-manager.js";
import { PrimaryKeyCodec } from "./primary-key.js";

const immutableRules = new WeakSet<object>();

export function rememberGenerationRule(rule: GenerationRule): void {
  immutableRules.add(rule);
}

const UNBOUND_LIMITS: Readonly<ResourceLimits> = {
  ...DEFAULT_RESOURCE_LIMITS,
  maxTransactionWorkingBytes: Number.MAX_SAFE_INTEGER,
  maxDocumentDepth: Number.MAX_SAFE_INTEGER,
};

export type GeneratedStrategy = "uuid" | "uuidv7" | "increment";

export type DefaultExpression =
  { readonly kind: "now" } | { readonly kind: "uuid"; readonly version: 4 | 7 };

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type JsonDefaultValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonDefaultValue[]
  | { readonly [key: string]: JsonDefaultValue };

export type DefaultValue = JsonDefaultValue | DefaultExpression;

export interface GenerationRule {
  readonly type: "string" | "number" | "boolean" | "date" | "json";
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly min?: number;
  readonly max?: number;
  readonly integer?: boolean;
  readonly nullable?: boolean;
  readonly required?: boolean;
  readonly primary?: boolean;
  readonly immutable?: boolean;
  readonly default?: DefaultValue;
  readonly generated?: GeneratedStrategy;
  readonly onUpdate?: { readonly kind: "now" };
}

export interface GenerationContext {
  readonly limits?: Readonly<ResourceLimits>;
  readonly operation: "insert" | "update";
  readonly now: Date;
  readonly sequence: (column: string, explicit?: number) => Promise<number>;
}

export function uuidV7(now: Date): string {
  const timestamp = now.getTime();

  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > 0xffffffffffff)
    throw new RangeError("UUID v7 timestamp is outside the 48-bit Unix millisecond range");

  const bytes = randomBytes(16);

  bytes.writeUIntBE(timestamp, 0, 6);
  bytes[6] = 0x70 | (bytes[6]! & 0x0f);
  bytes[8] = 0x80 | (bytes[8]! & 0x3f);

  const hex = bytes.toString("hex");

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function normalizeColumnValue(
  rule: GenerationRule,
  value: unknown,
  limits: Readonly<ResourceLimits> = DEFAULT_RESOURCE_LIMITS,
): unknown {
  if (value && typeof value === "object" && types.isProxy(value))
    throw new TypeError("Proxy values are not supported");

  if (value === null) {
    if (!rule.nullable || rule.primary) throw new TypeError("Column is not nullable");
    return null;
  }

  if (rule.type === "json") {
    validateJsonValue(value, limits);
    return value;
  }

  if (rule.type === "date") {
    if (
      types.isDate(value) &&
      (Object.getPrototypeOf(value) !== Date.prototype || Reflect.ownKeys(value).length)
    )
      throw new TypeError("Date requires an unmodified Date object");
    const date = types.isDate(value)
      ? value
      : typeof value === "string"
        ? new Date(value)
        : undefined;

    if (
      !date ||
      !Number.isFinite(Date.prototype.getTime.call(date)) ||
      (typeof value === "string" && Date.prototype.toISOString.call(date) !== value)
    )
      throw new TypeError("Date column requires a canonical UTC timestamp");

    return Date.prototype.toISOString.call(date);
  }

  if (typeof value !== rule.type || (typeof value === "number" && !Number.isFinite(value)))
    throw new TypeError(`Invalid ${rule.type} column value`);

  if (typeof value === "string" && (rule.minLength !== undefined || rule.maxLength !== undefined)) {
    let length = 0;

    for (const _character of value) length++;

    if (
      (rule.minLength !== undefined && length < rule.minLength) ||
      (rule.maxLength !== undefined && length > rule.maxLength)
    )
      throw new TypeError("String length is outside column constraints");
  }

  if (
    typeof value === "number" &&
    ((rule.min !== undefined && value < rule.min) ||
      (rule.max !== undefined && value > rule.max) ||
      (rule.integer && !Number.isInteger(value)))
  )
    throw new TypeError("Number is outside column constraints");

  if (rule.primary && (rule.type === "number" || rule.type === "string"))
    PrimaryKeyCodec.normalize(rule.type, value);

  if (
    rule.generated === "increment" &&
    (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
  )
    throw new TypeError("Incremental value must be a positive safe integer");

  if (rule.generated === "uuid" || rule.generated === "uuidv7") {
    const version = rule.generated === "uuid" ? 4 : 7;

    if (
      typeof value !== "string" ||
      !new RegExp(
        `^[0-9a-f]{8}-[0-9a-f]{4}-${version}[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`,
        "i",
      ).test(value)
    )
      throw new TypeError(`Invalid UUID v${version}`);
  }

  return Object.is(value, -0) ? 0 : value;
}

function validateFieldEncryption(rule: GenerationRule): void {
  if (!("encrypted" in rule) || rule.encrypted === undefined) return;
  const options = rule.encrypted;
  if (
    !options ||
    typeof options !== "object" ||
    Array.isArray(options) ||
    !("mode" in options) ||
    options.mode !== "randomized" ||
    Object.keys(options).some((key) => key !== "mode" && key !== "keyId") ||
    ("keyId" in options &&
      options.keyId !== undefined &&
      (typeof options.keyId !== "string" || !options.keyId.trim()))
  )
    throw new TypeError("Invalid field encryption configuration");
  if (rule.primary || ("unique" in rule && rule.unique))
    throw new TypeError("Encrypted fields cannot be primary or unique");
  if (rule.default !== undefined)
    throw new TypeError("Encrypted fields cannot declare a default value");
}

export function validateGenerationRule(
  rule: GenerationRule,
  limits: Readonly<ResourceLimits> = UNBOUND_LIMITS,
): void {
  estimateBytes(rule, limits.maxTransactionWorkingBytes, limits.maxDocumentDepth + 4, (item) => {
    if (item !== undefined) inspectJsonValue(item, true);
  });

  if (
    !rule ||
    Object.keys(rule).some(
      (key) =>
        ![
          "minLength",
          "maxLength",
          "min",
          "max",
          "integer",
          "type",
          "name",
          "nullable",
          "required",
          "primary",
          "unique",
          "encrypted",
          "immutable",
          "default",
          "generated",
          "onUpdate",
        ].includes(key),
    ) ||
    !["string", "number", "boolean", "date", "json"].includes(rule.type)
  )
    throw new TypeError("Invalid column type");

  validateFieldEncryption(rule);

  for (const key of ["minLength", "maxLength"] as const)
    if (
      rule[key] !== undefined &&
      (rule.type !== "string" || !Number.isSafeInteger(rule[key]) || rule[key]! < 0)
    )
      throw new TypeError(`Invalid ${key} constraint`);

  for (const key of ["min", "max"] as const)
    if (rule[key] !== undefined && (rule.type !== "number" || !Number.isFinite(rule[key])))
      throw new TypeError(`Invalid ${key} constraint`);

  if (rule.integer !== undefined && (rule.type !== "number" || typeof rule.integer !== "boolean"))
    throw new TypeError("Invalid integer constraint");

  if (
    (rule.minLength !== undefined &&
      rule.maxLength !== undefined &&
      rule.minLength > rule.maxLength) ||
    (rule.min !== undefined && rule.max !== undefined && rule.min > rule.max)
  )
    throw new TypeError("Invalid constraint range");

  if (
    rule.type === "json" &&
    (rule.primary || (rule as GenerationRule & { unique?: boolean }).unique)
  )
    throw new TypeError("JSON columns cannot be primary or unique");

  for (const key of ["nullable", "required", "primary", "immutable"] as const)
    if (rule[key] !== undefined && typeof rule[key] !== "boolean")
      throw new TypeError(`Invalid ${key} rule`);

  if (
    rule.primary &&
    (rule.type === "boolean" || rule.nullable || rule.immutable === false || rule.onUpdate)
  )
    throw new TypeError("Invalid primary column configuration");

  if (
    rule.generated !== undefined &&
    (!["uuid", "uuidv7", "increment"].includes(rule.generated) ||
      rule.type !== (rule.generated === "increment" ? "number" : "string"))
  )
    throw new TypeError("Generated strategy is incompatible with column type");

  if (rule.generated && rule.default !== undefined)
    throw new TypeError("A generated column cannot also define a default");

  if (
    rule.onUpdate !== undefined &&
    (!rule.onUpdate ||
      typeof rule.onUpdate !== "object" ||
      rule.type !== "date" ||
      rule.immutable ||
      rule.onUpdate.kind !== "now" ||
      Object.keys(rule.onUpdate).length !== 1)
  )
    throw new TypeError("Invalid update expression");

  if (rule.default !== undefined) {
    const value = rule.default;

    if (rule.type !== "json" && value && typeof value === "object") {
      const expression = value as DefaultExpression;
      const keys = Object.keys(value).sort().join(",");

      if (expression.kind === "now" && keys === "kind" && rule.type === "date") return;

      if (
        expression.kind === "uuid" &&
        keys === "kind,version" &&
        [4, 7].includes(expression.version) &&
        rule.type === "string"
      ) {
        normalizeColumnValue(rule, "00000000-0000-4000-8000-000000000000");
        return;
      }

      throw new TypeError("Invalid default expression");
    }

    normalizeColumnValue(rule, value, limits);
  }
}

export async function generateDocumentValues(
  rules: Readonly<Record<string, GenerationRule>>,
  input: Readonly<Record<string, unknown>>,
  context: GenerationContext,
  previous?: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  inspectJsonValue(rules, true);

  rules = Object.fromEntries(
    Object.entries(rules).map(([name, rule]) => {
      if (immutableRules.has(rule)) return [name, rule];
      const copy = cloneGenerationRule(rule);
      validateGenerationRule(copy, context.limits);
      return [name, copy];
    }),
  );

  input = snapshotDocumentInput(input, context.limits);

  if (previous) previous = snapshotDocumentInput(previous, context.limits);

  return generateOwnedDocumentValues(rules, input, context, previous);
}

export async function generateOwnedDocumentValues(
  rules: Readonly<Record<string, GenerationRule>>,
  input: Readonly<Record<string, unknown>>,
  context: GenerationContext,
  previous?: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  if (!(context.now instanceof Date) || !Number.isFinite(context.now.getTime()))
    throw new TypeError("Invalid operation timestamp");

  if (!["insert", "update"].includes(context.operation))
    throw new TypeError("Invalid document generation operation");

  const operationTime = new Date(context.now.getTime());

  if ((context.operation === "update") !== (previous !== undefined))
    throw new TypeError("Update requires an existing document");

  const document: Record<string, unknown> = Object.assign(Object.create(null), previous);

  for (const [key, value] of Object.entries(input))
    if (value !== undefined)
      Object.defineProperty(document, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });

  for (const [name, rule] of Object.entries(rules)) {
    if (document[name] !== undefined) {
      try {
        document[name] =
          rule.type === "json" && document[name] !== null && !types.isDate(document[name])
            ? document[name]
            : normalizeColumnValue(rule, document[name], context.limits);
      } catch (cause) {
        if (cause instanceof ResourceExhaustedError) throw cause;

        throw new TypeError(
          `Invalid column ${name}: ${cause instanceof Error ? cause.message : "invalid value"}`,
        );
      }
    }

    if (
      previous &&
      (rule.immutable || rule.primary) &&
      !jsonValuesEqual(document[name], previous[name])
    )
      throw new Error(`Immutable column cannot be changed: ${name}`);
  }

  if (previous) {
    for (const [name, rule] of Object.entries(rules))
      if (rule.onUpdate) document[name] = previous[name];

    const keys = new Set([...Object.keys(document), ...Object.keys(previous)]);

    const changed = [...keys].some((key) => !jsonValuesEqual(document[key], previous[key]));

    if (changed)
      for (const [name, rule] of Object.entries(rules)) {
        if (rule.onUpdate) document[name] = operationTime.toISOString();

        if (
          rule.generated === "increment" &&
          document[name] !== undefined &&
          document[name] !== previous[name]
        )
          await context.sequence(name, document[name] as number);
      }
  } else {
    for (const [name, rule] of Object.entries(rules)) {
      if (document[name] === undefined) {
        if (rule.generated === "increment") document[name] = await context.sequence(name);
        else if (rule.generated)
          document[name] = rule.generated === "uuid" ? randomUUID() : uuidV7(operationTime);
        else if (rule.default !== undefined) {
          const value = rule.default;

          document[name] =
            rule.type === "json"
              ? cloneJsonValue(value)
              : value && typeof value === "object"
                ? (value as DefaultExpression).kind === "now"
                  ? operationTime.toISOString()
                  : (value as { version?: number }).version === 4
                    ? randomUUID()
                    : uuidV7(operationTime)
                : value;
        }
      } else if (rule.generated === "increment")
        await context.sequence(name, document[name] as number);
    }
  }

  for (const [name, rule] of Object.entries(rules))
    if (document[name] === undefined) {
      if (rule.required || rule.primary) throw new Error(`Missing required column: ${name}`);
    } else if (rule.type !== "json" || document[name] === null || types.isDate(document[name]))
      document[name] = normalizeColumnValue(rule, document[name], context.limits);

  return document;
}

export function validateJsonValue(
  value: unknown,
  limits: Readonly<ResourceLimits> = DEFAULT_RESOURCE_LIMITS,
): asserts value is JsonValue {
  estimateBytes(value, limits.maxTransactionWorkingBytes, limits.maxDocumentDepth, (item) =>
    inspectJsonValue(item),
  );
}

export function inspectJsonValue(item: unknown, metadata = false): void {
  if (item === null || typeof item === "string" || typeof item === "boolean") return;

  if (typeof item === "number" && Number.isFinite(item)) return;

  if (!item || typeof item !== "object" || types.isProxy(item))
    throw new TypeError("Invalid JSON value");

  const array = Array.isArray(item);
  const prototype = Object.getPrototypeOf(item);

  if (prototype !== (array ? Array.prototype : Object.prototype) && !(!array && prototype === null))
    throw new TypeError("JSON requires plain objects and arrays");

  if ("toJSON" in item) throw new TypeError("JSON serialization hooks are not supported");

  let count = 0;

  for (const key of Reflect.ownKeys(item)) {
    if (array && key === "length") continue;

    if (
      typeof key !== "string" ||
      (metadata
        ? ["__proto__", "toJSON"]
        : ["__proto__", "constructor", "prototype", "toJSON"]
      ).includes(key)
    )
      throw new TypeError("Unsafe JSON property");

    const descriptor = Object.getOwnPropertyDescriptor(item, key)!;

    if (!("value" in descriptor) || !descriptor.enumerable)
      throw new TypeError("JSON requires enumerable data properties; accessors are not supported");

    if (array && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length))
      throw new TypeError("Invalid JSON array property");

    count++;
  }

  if (array && count !== item.length) throw new TypeError("Sparse JSON arrays are not supported");
}

export function snapshotDocumentInput(
  input: Readonly<Record<string, unknown>>,
  limits: Readonly<ResourceLimits> = DEFAULT_RESOURCE_LIMITS,
): Record<string, unknown> {
  measureDocumentInput(input, limits);

  return cloneDocumentInput(input);
}

function measureDocumentInput(
  input: Readonly<Record<string, unknown>>,
  limits: Readonly<ResourceLimits>,
): number {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new TypeError("Document must be an object");

  return estimateBytes(
    input,
    limits.maxTransactionWorkingBytes,
    limits.maxDocumentDepth,
    (item, depth) => {
      if (depth === 1 && item === undefined) return;
      if (depth === 1 && types.isDate(item)) {
        if (Reflect.ownKeys(item).length || Object.getPrototypeOf(item) !== Date.prototype)
          throw new TypeError("Date requires an unmodified Date object");

        return;
      }

      inspectJsonValue(item);
    },
  );
}

function cloneDocumentInput(input: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null);

  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) {
      result[key] = undefined;
      continue;
    }

    result[key] = types.isDate(value)
      ? new Date(Date.prototype.getTime.call(value))
      : cloneJsonValue(value);
  }

  return result;
}

export function cloneJsonValue<T>(value: T): T {
  if (types.isDate(value)) return new Date(Date.prototype.getTime.call(value)) as T;

  if (!value || typeof value !== "object") return (Object.is(value, -0) ? 0 : value) as T;

  const result = Array.isArray(value) ? [] : {};

  type Frame = { source: object; target: Record<string, unknown>; keys: string[]; offset: number };

  const pending: Frame[] = [{ source: value, target: result, keys: Object.keys(value), offset: 0 }];

  while (pending.length) {
    const frame = pending[pending.length - 1]!;

    if (frame.offset === frame.keys.length) {
      pending.pop();
      continue;
    }

    const key = frame.keys[frame.offset++]!;
    const child = Object.getOwnPropertyDescriptor(frame.source, key)!.value;

    if (types.isDate(child)) frame.target[key] = new Date(Date.prototype.getTime.call(child));
    else if (child && typeof child === "object") {
      const copy = Array.isArray(child) ? [] : {};
      frame.target[key] = copy;
      pending.push({ source: child, target: copy, keys: Object.keys(child), offset: 0 });
    } else frame.target[key] = Object.is(child, -0) ? 0 : child;
  }

  return result as T;
}

export function cloneDefaultValue(value: DefaultValue): DefaultValue {
  validateJsonValue(value, {
    ...DEFAULT_RESOURCE_LIMITS,
    maxTransactionWorkingBytes: Number.MAX_SAFE_INTEGER,
    maxDocumentDepth: Number.MAX_SAFE_INTEGER,
  });

  const cloned = cloneJsonValue(value);

  const pending: unknown[] = [cloned];

  while (pending.length) {
    const item = pending.pop();

    if (item && typeof item === "object") {
      for (const child of Object.values(item)) pending.push(child);
      Object.freeze(item);
    }
  }

  return cloned;
}

export function captureDocumentInput(
  input: Readonly<Record<string, unknown>>,
  resources: ResourceScope,
  limits: Readonly<ResourceLimits>,
): { document: Record<string, unknown>; release(): void } {
  const size = measureDocumentInput(input, limits);

  if (size * 4 > limits.maxTransactionWorkingBytes)
    throw new ResourceExhaustedError("workingBytes", limits.maxTransactionWorkingBytes);

  const reservation = resources.reserve({ workingBytes: size * 4 });

  try {
    return { document: cloneDocumentInput(input), release: () => reservation.release() };
  } catch (error) {
    reservation.release();
    throw error;
  }
}

export function cloneGenerationRule<T extends Partial<GenerationRule>>(rule: T): T {
  estimateBytes(rule, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, (item) => {
    if (item !== undefined) inspectJsonValue(item, true);
  });

  if (rule.type === "json" && rule.default !== undefined)
    validateJsonValue(rule.default, UNBOUND_LIMITS);

  return cloneJsonValue(rule);
}

export function jsonValuesEqual(left: unknown, right: unknown): boolean {
  const pending: Array<[unknown, unknown]> = [[left, right]];

  while (pending.length) {
    let [a, b] = pending.pop()!;

    if (types.isDate(a)) a = Date.prototype.toISOString.call(a);

    if (types.isDate(b)) b = Date.prototype.toISOString.call(b);

    if (a === b) continue;

    if (
      !a ||
      !b ||
      typeof a !== "object" ||
      typeof b !== "object" ||
      Array.isArray(a) !== Array.isArray(b)
    )
      return false;

    const keys = Object.keys(a),
      other = Object.keys(b);

    if (keys.length !== other.length) return false;

    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      if (key !== other[i]) return false;
      pending.push([(a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]]);
    }
  }

  return true;
}
