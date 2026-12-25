import { validateRelational } from "./relational-validator.js";
import type { AggregateQuery } from "../model/relational.js";
import {
  isValidSchemaName,
  fieldDefinition,
  type CollectionDefinition,
  type FieldDefinition,
  type IndexScalar,
} from "../../catalog/collection-schema-model.js";
import type { LogicalQuery, QueryPredicate } from "../model/query.js";
import { joinSchema, planJoins } from "../model/join-schema.js";

const MAX_PREDICATE_DEPTH = 64;
const MAX_IN_VALUES = 10_000;

function validateValue(
  field: string,
  definition: FieldDefinition | undefined,
  value: IndexScalar,
): void {
  if (value === null) {
    if (definition && !definition.nullable) throw new Error(`Field ${field} is not nullable`);
    return;
  }

  if (!definition) {
    if (
      !(value instanceof Date) &&
      typeof value != "string" &&
      typeof value != "number" &&
      typeof value != "boolean"
    )
      throw new Error(`Invalid query value for ${field}`);

    if (typeof value == "number" && !Number.isFinite(value))
      throw new Error(`Invalid query number for ${field}`);

    return;
  }

  const valid =
    definition.type == "date"
      ? (value instanceof Date && Number.isFinite(value.getTime())) ||
        (typeof value == "string" &&
          Number.isFinite(new Date(value).getTime()) &&
          new Date(value).toISOString() == value)
      : typeof value == definition.type && (typeof value != "number" || Number.isFinite(value));

  if (!valid) throw new Error(`Query value does not match field ${field}`);
}

function field(
  schema: CollectionDefinition,
  name: string,
  projection = false,
): FieldDefinition | undefined {
  if (name == "$id") return fieldDefinition(schema, "$id")!;
  if (!(name.includes(".") && fieldDefinition(schema, name)) && !isValidSchemaName(name))
    throw new Error(`Invalid query field: ${name}`);

  const definition = fieldDefinition(schema, name);
  if (definition?.encrypted && !projection)
    throw new Error("Cannot filter or order by an encrypted field");

  if (schema.fields && schema.allowAdditionalFields !== true && !definition)
    throw new Error(`Unknown query field: ${name}`);

  return definition;
}

function predicate(schema: CollectionDefinition, value: QueryPredicate, depth: number): void {
  if (depth > MAX_PREDICATE_DEPTH) throw new Error("Query predicate nesting is too deep");

  if (!value || typeof value != "object") throw new Error("Invalid query predicate");

  switch (value.type) {
    case "comparison": {
      const definition = field(schema, value.field);

      if (definition?.type === "json") throw new Error("JSON comparisons are not supported");

      if (!["eq", "ne", "gt", "gte", "lt", "lte"].includes(value.operator))
        throw new Error("Invalid comparison operator");

      validateValue(value.field, definition, value.value);

      if (["gt", "gte", "lt", "lte"].includes(value.operator) && value.value === null)
        throw new Error("Null only supports equality comparisons");

      return;
    }

    case "in": {
      const definition = field(schema, value.field);

      if (definition?.type === "json") throw new Error("JSON comparisons are not supported");

      if (!Array.isArray(value.values) || value.values.length > MAX_IN_VALUES)
        throw new Error("Invalid IN value list");

      for (const item of value.values) validateValue(value.field, definition, item);

      return;
    }

    case "isNull":
    case "isMissing":
      field(schema, value.field);
      return;

    case "and":
    case "or":
      if (!Array.isArray(value.predicates) || value.predicates.length == 0)
        throw new Error(`${value.type.toUpperCase()} requires predicates`);

      for (const child of value.predicates) predicate(schema, child, depth + 1);
      return;

    case "not":
      predicate(schema, value.predicate, depth + 1);
      return;

    default:
      throw new Error("Unknown query predicate");
  }
}

export function validatePredicateComplexity(
  query: LogicalQuery,
  maxDepth = 32,
  maxNodes = 4096,
): void {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: query.where, depth: 0 }];

  let count = 0;

  while (stack.length) {
    const { value, depth } = stack.pop()!;

    if (value == null) continue;

    if (++count > maxNodes || depth > maxDepth)
      throw new Error("Query predicate complexity limit exceeded");

    if (!value || typeof value != "object") throw new Error("Invalid query predicate");

    const node = value as Record<string, unknown>;

    if (Array.isArray(node.predicates)) {
      if (node.predicates.length + count + stack.length > maxNodes)
        throw new Error("Query predicate complexity limit exceeded");

      for (const child of node.predicates) stack.push({ value: child, depth: depth + 1 });
    }

    if (node.predicate) stack.push({ value: node.predicate, depth: depth + 1 });
  }
}

export function validateQuery(
  query: LogicalQuery,
  catalog: ReadonlyMap<string, CollectionDefinition>,
  limits?: { readonly maxPredicateDepth: number; readonly maxPredicateNodes: number },
): CollectionDefinition {
  if (!query || typeof query != "object" || !isValidSchemaName(query.collection))
    throw new Error("Invalid logical query");

  if (
    query.accessPolicy !== undefined &&
    query.accessPolicy !== "allow-scan" &&
    query.accessPolicy !== "require-index"
  )
    throw new Error("Invalid query access policy");

  if (!catalog.has(query.collection)) throw new Error(`Unknown collection: ${query.collection}`);

  if (query.decrypt !== undefined) {
    if (query.relational || query.joins?.length || query.resultMode === "root-ids")
      throw new Error("Decryption requires a single-collection document query");
    if (query.decrypt !== true) {
      if (!Array.isArray(query.decrypt)) throw new TypeError("Invalid decrypt option");
      const schema = catalog.get(query.collection)!;
      const seen = new Set<string>();
      for (const name of query.decrypt) {
        if (
          typeof name !== "string" ||
          !isValidSchemaName(name) ||
          !schema.fields?.[name]?.encrypted
        )
          throw new Error("Only encrypted fields can be requested for decryption");
        if (seen.has(name)) throw new Error(`Duplicate decrypt field: ${name}`);
        seen.add(name);
      }
    }
  }

  if (query.resultMode !== undefined && !["rows", "roots", "root-ids"].includes(query.resultMode))
    throw new Error("Invalid join result mode");

  if (query.resultMode === "root-ids" && (query.orderBy || query.cursor || query.projection))
    throw new Error("Root ID selection cannot order, project or use cursors");

  validatePredicateComplexity(query, limits?.maxPredicateDepth, limits?.maxPredicateNodes);

  if (
    query.relational &&
    (!Array.isArray(query.relational.select) ||
      !query.relational.select.length ||
      query.relational.select.length > (limits?.maxPredicateNodes ?? 4096) ||
      (query.relational.groupBy !== undefined &&
        (!Array.isArray(query.relational.groupBy) ||
          query.relational.groupBy.length > query.relational.select.length + 64)))
  )
    throw new Error("Invalid relational selection");

  for (const join of query.joins ?? [])
    if (join?.on)
      validatePredicateComplexity(
        { collection: join.collection, where: join.on },
        limits?.maxPredicateDepth,
        limits?.maxPredicateNodes,
      );

  planJoins(query, catalog);

  const schema = joinSchema(query, catalog);

  for (const join of query.joins ?? [])
    if (join.on) {
      validatePredicateComplexity(
        { collection: join.collection, where: join.on },
        limits?.maxPredicateDepth,
        limits?.maxPredicateNodes,
      );

      predicate(catalog.get(join.collection)!, join.on, 0);
    }

  if (query.where) predicate(schema, query.where, 0);

  if (query.relational) {
    validateRelational(query as AggregateQuery, schema, limits);
    return schema;
  }

  const orders = new Set<string>();

  for (const order of query.orderBy ?? []) {
    if (field(schema, order.field)?.type === "json")
      throw new Error("JSON sorting is not supported");

    if (order.direction != "ASC" && order.direction != "DESC")
      throw new Error("Invalid query order");

    if (orders.has(order.field)) throw new Error(`Duplicate order field: ${order.field}`);
    orders.add(order.field);
  }

  const projection = new Set<string>();

  for (const name of query.projection ?? []) {
    if (name == "$id") throw new Error("Record ID is already returned outside the document");

    field(schema, name, true);
    if (projection.has(name)) throw new Error(`Duplicate projection field: ${name}`);

    projection.add(name);
  }

  if (query.projection && query.projection.length == 0)
    throw new Error("Projection cannot be empty");

  if (
    query.limit != null &&
    (!Number.isSafeInteger(query.limit) || query.limit < 0 || query.limit > 1_000_000)
  )
    throw new Error("Invalid query limit");

  if (
    query.cursor != null &&
    (typeof query.cursor != "string" || query.cursor.length == 0 || query.cursor.length > 16_384)
  )
    throw new Error("Invalid query cursor");

  return schema;
}
