import { types } from "node:util";
import { normalizeColumnValue, ResourceExhaustedError } from "@duraxis/core";
import { InvalidColumnError } from "../errors/index.js";
import type { ColumnMetadata } from "../metadata/entity-metadata.js";

export class ValueTransformer {
  public toDocument<TEntity extends object>(
    column: ColumnMetadata<TEntity>,
    value: unknown,
  ): unknown {
    if (column.type === "json") return value;

    if (column.type === "date" && value !== null && !types.isDate(value))
      return this.invalid(column, "valid Date");

    try {
      return normalizeColumnValue(column, value);
    } catch (error) {
      if (error instanceof ResourceExhaustedError) throw error;

      throw new InvalidColumnError(error instanceof Error ? error.message : "Invalid column value");
    }
  }

  public fromDocument<TEntity extends object>(
    column: ColumnMetadata<TEntity>,
    value: unknown,
  ): unknown {
    if (value === null) {
      if (!column.nullable)
        throw new InvalidColumnError(`Stored column ${column.field} is not nullable`);

      return null;
    }

    if (column.type == "date") {
      if (typeof value != "string") return this.invalid(column, "canonical date string");

      const date = new Date(value);

      return !Number.isFinite(date.getTime()) || date.toISOString() != value
        ? this.invalid(column, "canonical date string")
        : date;
    }

    return this.toDocument(column, value);
  }

  private invalid<TEntity extends object>(
    column: ColumnMetadata<TEntity>,
    expected: string,
  ): never {
    throw new InvalidColumnError(`Column ${column.property} must be a ${expected}`);
  }
}
