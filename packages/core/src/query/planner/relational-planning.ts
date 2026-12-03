import {
  fieldDefinition,
  indexFields,
  primaryColumn,
  type CollectionDefinition,
} from "../../catalog/collection-schema.js";
import type { LogicalQuery, QueryPredicate, QueryOrder } from "../model/query.js";
import { PredicateAnalyzer } from "./predicate-analyzer.js";
import type { PhysicalAccess } from "./physical-plan.js";

export function requiredFields(query: LogicalQuery): readonly string[] {
  const fields = new Set<string>();
  const visit = (p: QueryPredicate | undefined, alias?: string): void => {
    if (!p) return;
    if (p.type === "and" || p.type === "or") p.predicates.forEach((child) => visit(child, alias));
    else if (p.type === "not") visit(p.predicate, alias);
    else fields.add(alias ? `${alias}.${p.field}` : p.field);
  };
  visit(query.where);
  for (const e of query.relational?.select ?? []) if (e.field !== "*") fields.add(e.field);
  for (const f of query.relational?.groupBy ?? []) fields.add(f);
  for (const join of query.joins ?? []) visit(join.on, join.alias);
  for (const join of query.joins ?? [])
    for (const key of join.keys) {
      fields.add(`${join.source}.${key.source}`);
      fields.add(`${join.alias}.${key.target}`);
    }
  return [...fields].sort();
}
export function requiredFieldsForAlias(query: LogicalQuery, alias: string): readonly string[] {
  const root = query.alias ?? query.collection;
  return requiredFields(query).flatMap((field) => {
    const dot = field.indexOf(".");
    if (dot < 0) return alias === root ? [field] : [];
    return field.slice(0, dot) === alias ? [field.slice(dot + 1)] : [];
  });
}
export function covering(
  query: LogicalQuery,
  schema: CollectionDefinition,
  indexName?: string,
  required?: readonly string[],
  present: readonly string[] = [],
): boolean {
  if (!query.relational && !required) return false;
  const index = schema.indexes.find((i) => i.name === indexName);
  const primary = primaryColumn(schema)[0];
  const parts = index ? indexFields(index) : [];
  const available = new Set(["$id", primary, ...parts.map((p) => p.field)]);
  if (
    !(required ?? requiredFieldsForAlias(query, query.alias ?? query.collection)).every((f) =>
      available.has(f),
    )
  )
    return false;
  return rowCoverage(query, schema, indexName, present);
}
export function rowCoverage(
  query: LogicalQuery,
  schema: CollectionDefinition,
  indexName?: string,
  present: readonly string[] = [],
): boolean {
  const index = schema.indexes.find((i) => i.name === indexName);
  const parts = index ? indexFields(index) : [];
  const analysis = new PredicateAnalyzer().analyze(query.where, schema);
  return parts.every((p) => {
    const definition = fieldDefinition(schema, p.field);
    if (definition?.primary || definition?.required || present.includes(p.field)) return true;
    // In a global aggregate, an omitted row cannot contribute when every accumulator
    // ignores missing values of this same component. COUNT(*) and grouped queries
    // deliberately do not satisfy this proof.
    if (
      !query.joins?.length &&
      !query.relational?.groupBy?.length &&
      query.relational?.select.length &&
      query.relational.select.every(
        (e) => e.type === "aggregate" && e.field === p.field && e.field !== "*",
      )
    )
      return true;

    const constraint = analysis.constraints.get(p.field);
    return (
      constraint &&
      (constraint.hasEquality ||
        constraint.in !== undefined ||
        [constraint.gt, constraint.gte, constraint.lt, constraint.lte].some((v) => v !== undefined))
    );
  });
}
export function aggregateOrdering(access: PhysicalAccess, schema: CollectionDefinition) {
  if (access.type === "secondary-index-range-scan" || access.type === "secondary-index-scan") {
    const index = schema.indexes.find((i) => i.name === access.index)!;
    const prefix = access.type === "secondary-index-range-scan" ? access.prefix.length : 0;
    return indexFields(index)
      .slice(prefix)
      .map((part) => ({
        field: part.field,
        direction: (access.direction === "DESC"
          ? part.order === "ASC"
            ? "DESC"
            : "ASC"
          : part.order) as "ASC" | "DESC",
      }));
  }
  return access.producedOrdering;
}

export function coveredPredicate(
  predicate: QueryPredicate | undefined,
  available: ReadonlySet<string>,
): QueryPredicate | undefined {
  if (!predicate) return undefined;
  if (predicate.type === "and") {
    const predicates = predicate.predicates
      .map((p) => coveredPredicate(p, available))
      .filter((p): p is QueryPredicate => p !== undefined);
    return predicates.length ? { type: "and", predicates } : undefined;
  }
  if (predicate.type === "or" || predicate.type === "not") return undefined;
  return available.has(predicate.field) ? predicate : undefined;
}

/** Joins preserve root row order while exposing qualified root references. */
export function rootFieldName(query: LogicalQuery, field: string): string {
  const prefix = `${query.alias ?? query.collection}.`;
  return field.startsWith(prefix) ? field.slice(prefix.length) : field;
}

export function distinctStrategy(
  query: LogicalQuery,
  ordering: readonly QueryOrder[],
): "streaming" | "hash" {
  const selection = query.relational!;
  return !selection.groupBy?.length &&
    selection.select.every(
      (expression, i) =>
        expression.type === "field" &&
        ordering[i] !== undefined &&
        rootFieldName(query, ordering[i]!.field) === rootFieldName(query, expression.field),
    )
    ? "streaming"
    : "hash";
}
