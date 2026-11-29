import { randomBytes, randomUUID } from "node:crypto";
import { PrimaryKeyCodec } from "./primary-key.js";

export type GeneratedStrategy = "uuid" | "uuidv7" | "increment";
export type DefaultExpression =
  { readonly kind: "now" } | { readonly kind: "uuid"; readonly version: 4 | 7 };
export type DefaultValue = string | number | boolean | null | DefaultExpression;
export interface GenerationRule {
  readonly type: "string" | "number" | "boolean" | "date";
  readonly nullable?: boolean;
  readonly required?: boolean;
  readonly primary?: boolean;
  readonly immutable?: boolean;
  readonly default?: DefaultValue;
  readonly generated?: GeneratedStrategy;
  readonly onUpdate?: { readonly kind: "now" };
}
export interface GenerationContext {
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

export function normalizeColumnValue(rule: GenerationRule, value: unknown): unknown {
  if (value === null) {
    if (!rule.nullable || rule.primary) throw new TypeError("Column is not nullable");
    return null;
  }

  if (rule.type === "date") {
    const date =
      value instanceof Date ? value : typeof value === "string" ? new Date(value) : undefined;

    if (
      !date ||
      !Number.isFinite(date.getTime()) ||
      (typeof value === "string" && date.toISOString() !== value)
    )
      throw new TypeError("Date column requires a canonical UTC timestamp");

    return date.toISOString();
  }

  if (typeof value !== rule.type || (typeof value === "number" && !Number.isFinite(value)))
    throw new TypeError(`Invalid ${rule.type} column value`);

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

export function validateGenerationRule(rule: GenerationRule): void {
  if (
    !rule ||
    Object.keys(rule).some(
      (key) =>
        ![
          "type",
          "name",
          "nullable",
          "required",
          "primary",
          "unique",
          "immutable",
          "default",
          "generated",
          "onUpdate",
        ].includes(key),
    ) ||
    !["string", "number", "boolean", "date"].includes(rule.type)
  )
    throw new TypeError("Invalid column type");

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

    if (value && typeof value === "object") {
      const keys = Object.keys(value).sort().join(",");

      if (value.kind === "now" && keys === "kind" && rule.type === "date") return;

      if (
        value.kind === "uuid" &&
        keys === "kind,version" &&
        [4, 7].includes(value.version) &&
        rule.type === "string"
      )
        return;

      throw new TypeError("Invalid default expression");
    }

    normalizeColumnValue(rule, value);
  }
}

export async function generateDocumentValues(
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
    validateGenerationRule(rule);

    if (document[name] !== undefined) {
      try {
        document[name] = normalizeColumnValue(rule, document[name]);
      } catch (cause) {
        throw new TypeError(
          `Invalid column ${name}: ${cause instanceof Error ? cause.message : "invalid value"}`,
        );
      }
    }

    if (
      previous &&
      (rule.immutable || rule.primary) &&
      JSON.stringify(document[name]) !== JSON.stringify(previous[name])
    )
      throw new Error(`Immutable column cannot be changed: ${name}`);
  }

  if (previous) {
    for (const [name, rule] of Object.entries(rules))
      if (rule.onUpdate) document[name] = previous[name];

    const keys = new Set([...Object.keys(document), ...Object.keys(previous)]);

    const changed = [...keys].some(
      (key) => JSON.stringify(document[key]) !== JSON.stringify(previous[key]),
    );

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
            value && typeof value === "object"
              ? value.kind === "now"
                ? operationTime.toISOString()
                : value.version === 4
                  ? randomUUID()
                  : uuidV7(operationTime)
              : value;
        }
      } else if (rule.generated === "increment")
        await context.sequence(name, document[name] as number);
    }
  }

  for (const [name, rule] of Object.entries(rules)) {
    if (document[name] === undefined) {
      if (rule.required || rule.primary) throw new Error(`Missing required column: ${name}`);
    } else document[name] = normalizeColumnValue(rule, document[name]);
  }

  return document;
}
