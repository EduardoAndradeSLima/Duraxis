import { cloneGenerationRule } from "@duraxis/core";
import type { ColumnOptions } from "../metadata/entity-metadata.js";
import { Column } from "./column.decorator.js";

function rejectOptions(options: object, reserved: readonly string[]): void {
  options = cloneGenerationRule(options);

  for (const key of reserved)
    if (Object.hasOwn(options, key))
      throw new TypeError(`Unsupported specialized column option: ${key}`);
}

export function PrimaryColumn(options: Omit<ColumnOptions, "primary">): PropertyDecorator {
  options = cloneGenerationRule(options);

  rejectOptions(options, ["primary"]);

  return Column({ ...options, primary: true });
}

export function PrimaryGeneratedColumn(
  strategy: "uuid" | "uuidv7" | "increment",
  options: Omit<ColumnOptions, "type" | "primary" | "generated" | "default"> = {},
): PropertyDecorator {
  rejectOptions(options, ["type", "primary", "generated", "default"]);

  return Column({
    ...options,
    type: strategy === "increment" ? "number" : "string",
    primary: true,
    generated: strategy,
  });
}

export function CreateDateColumn(
  options: Omit<ColumnOptions, "type" | "default" | "generated" | "onUpdate"> = {},
): PropertyDecorator {
  rejectOptions(options, ["type", "default", "generated", "onUpdate"]);

  if (options.immutable === false) throw new TypeError("Creation timestamps must be immutable");

  return Column({ ...options, type: "date", default: { kind: "now" }, immutable: true });
}

export function UpdateDateColumn(
  options: Omit<ColumnOptions, "type" | "default" | "generated" | "onUpdate" | "primary"> & {
    readonly primary?: false;
  } = {},
): PropertyDecorator {
  rejectOptions(options, ["type", "default", "generated", "onUpdate"]);

  if (options.primary) throw new TypeError("An update timestamp cannot be primary");

  return Column({ ...options, type: "date", default: { kind: "now" }, onUpdate: { kind: "now" } });
}
