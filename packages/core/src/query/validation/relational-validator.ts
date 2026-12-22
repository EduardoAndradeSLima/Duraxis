import {
  fieldDefinition,
  type CollectionDefinition,
  type FieldDefinition,
} from "../../catalog/collection-schema-model.js";
import { QueryPredicate } from "../model/query.js";
import type { AggregateQuery } from "../model/relational.js";
import { validatePredicateComplexity, validateQuery } from "./query-validator.js";

export function validateRelational(
  query: AggregateQuery,
  schema: CollectionDefinition,
  limits?: { readonly maxPredicateDepth: number; readonly maxPredicateNodes: number },
): CollectionDefinition {
  if (
    query.lock ||
    query.cursor ||
    query.projection ||
    (query.resultMode && query.resultMode !== "rows")
  )
    throw new Error(
      "Relational queries do not support entity projection, root results, locking or cursors",
    );

  const selection = query.relational;

  if (
    !selection ||
    !Array.isArray(selection.select) ||
    !selection.select.length ||
    selection.select.length > (limits?.maxPredicateNodes ?? 4096)
  )
    throw new Error("Invalid relational selection");

  if (selection.distinct !== undefined && typeof selection.distinct !== "boolean")
    throw new Error("Invalid DISTINCT");

  if (
    selection.groupBy !== undefined &&
    (!Array.isArray(selection.groupBy) || selection.groupBy.length > selection.select.length + 64)
  )
    throw new Error("Invalid grouping");

  const requireField = (name: string) => {
    if (typeof name !== "string") throw new Error("Invalid relational field");

    const field = fieldDefinition(schema, name);
    if (field?.encrypted) throw new Error("Unsupported relational operation on an encrypted field");

    if (!field || field.type === "json")
      throw new Error(`Unknown or unsupported relational field: ${name}`);

    return field;
  };

  const knownPredicate = (predicate: QueryPredicate | undefined, alias?: string): void => {
    if (!predicate) return;

    if (predicate.type === "and" || predicate.type === "or")
      predicate.predicates.forEach((p) => knownPredicate(p, alias));
    else if (predicate.type === "not") knownPredicate(predicate.predicate, alias);
    else if (!fieldDefinition(schema, alias ? `${alias}.${predicate.field}` : predicate.field))
      throw new Error(`Unknown relational predicate field: ${predicate.field}`);
  };

  knownPredicate(query.where);

  for (const join of query.joins ?? []) knownPredicate(join.on, join.alias);

  const groups = new Set<string>();

  for (const name of selection.groupBy ?? []) {
    requireField(name);
    if (groups.has(name)) throw new Error(`Duplicate grouping field: ${name}`);
    groups.add(name);
  }

  const aggregated = selection.select.some((e) => e.type === "aggregate") || groups.size > 0;
  const fields: Record<string, FieldDefinition> = Object.create(null);

  for (const expression of selection.select) {
    if (
      !expression ||
      typeof expression !== "object" ||
      typeof expression.alias !== "string" ||
      expression.alias.length > 64 ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(expression.alias) ||
      ["__proto__", "prototype", "constructor"].includes(expression.alias) ||
      Object.hasOwn(fields, expression.alias)
    )
      throw new Error("Invalid, unsafe or duplicate output alias");

    if (expression.type === "field") {
      const definition = requireField(expression.field);

      if (aggregated && !groups.has(expression.field))
        throw new Error(`Non-grouped selected field: ${expression.field}`);

      fields[expression.alias] = { ...definition, primary: false, nullable: true };
    } else if (expression.type === "aggregate") {
      if (!["count", "countDistinct", "sum", "avg", "min", "max"].includes(expression.function))
        throw new Error("Unknown aggregate function");

      if (expression.field === "*" && expression.function !== "count")
        throw new Error("Only COUNT accepts *");

      const definition =
        expression.field === "*" ? { type: "number" as const } : requireField(expression.field);

      if (["sum", "avg"].includes(expression.function) && definition.type !== "number")
        throw new Error("SUM and AVG require numeric fields");

      fields[expression.alias] = {
        type: ["count", "countDistinct", "sum", "avg"].includes(expression.function)
          ? "number"
          : definition.type,
        nullable: true,
      };
    } else throw new Error("Unknown relational expression");
  }

  const validateReferences = (p: QueryPredicate | undefined, depth = 0): void => {
    if (!p) return;

    if (depth > (limits?.maxPredicateDepth ?? 32))
      throw new Error("HAVING complexity limit exceeded");

    if (p.type === "and" || p.type === "or") {
      if (!Array.isArray(p.predicates)) throw new Error("Invalid HAVING predicate");
      p.predicates.forEach((child) => validateReferences(child, depth + 1));
    } else if (p.type === "not") validateReferences(p.predicate, depth + 1);
    else if (!Object.hasOwn(fields, p.field)) throw new Error(`Unknown HAVING alias: ${p.field}`);
  };

  validatePredicateComplexity(
    { collection: schema.name, where: selection.having },
    limits?.maxPredicateDepth,
    limits?.maxPredicateNodes,
  );

  validateReferences(selection.having);

  for (const order of query.orderBy ?? [])
    if (!Object.hasOwn(fields, order.field))
      throw new Error(`Unknown ordering alias: ${order.field}`);

  const output = { ...schema, fields, allowAdditionalFields: false, indexes: [] };

  validateQuery(
    {
      collection: schema.name,
      where: selection.having,
      orderBy: query.orderBy,
      limit: query.limit,
    },
    new Map([[schema.name, output]]),
    limits,
  );

  return output;
}
