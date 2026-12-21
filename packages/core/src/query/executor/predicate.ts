import { type PrimaryKeyValue } from "../../generation/primary-key.js";
import {
  indexedValue,
  fieldDefinition,
  type CollectionDefinition,
  type DocumentRecord,
  type IndexScalar,
} from "../../catalog/collection-schema-model.js";
import { compareIndexScalars } from "../../indexes/index-key.js";
import type { QueryOrder, QueryPredicate } from "../model/query.js";

export interface QueryRow {
  readonly id: PrimaryKeyValue;
  readonly document: DocumentRecord;
  readonly bindings?: Readonly<Record<string, QueryRow | null>>;
  readonly matches?: readonly Readonly<Record<string, QueryRow | null>>[];
}

function value(
  schema: CollectionDefinition,
  document: DocumentRecord,
  field: string,
  id?: PrimaryKeyValue,
): IndexScalar | undefined {
  return field == "$id" ? id : indexedValue(document, field, fieldDefinition(schema, field), id);
}

function normalizeExpected(
  schema: CollectionDefinition,
  field: string,
  expected: IndexScalar,
): IndexScalar {
  if (fieldDefinition(schema, field)?.type == "date" && typeof expected == "string")
    return new Date(expected);
  return expected;
}

export function evaluatePredicate(
  schema: CollectionDefinition,
  document: DocumentRecord,
  predicate: QueryPredicate,
  id?: PrimaryKeyValue,
): boolean {
  switch (predicate.type) {
    case "comparison": {
      const actual = value(schema, document, predicate.field, id);
      if (actual === undefined) return false;

      const expected = normalizeExpected(schema, predicate.field, predicate.value);
      const comparison = compareIndexScalars(actual, expected);

      switch (predicate.operator) {
        case "eq":
          return comparison == 0;
        case "ne":
          return comparison != 0;
        case "gt":
          return comparison > 0;
        case "gte":
          return comparison >= 0;
        case "lt":
          return comparison < 0;
        case "lte":
          return comparison <= 0;
      }
    }

    case "in": {
      const actual = value(schema, document, predicate.field, id);
      return (
        actual !== undefined &&
        predicate.values.some(
          (item) =>
            compareIndexScalars(actual, normalizeExpected(schema, predicate.field, item)) == 0,
        )
      );
    }

    case "isNull":
      return (
        predicate.field != "$id" &&
        Object.hasOwn(document, predicate.field) &&
        document[predicate.field] === null
      );

    case "isMissing":
      return predicate.field != "$id" && !Object.hasOwn(document, predicate.field);

    case "and":
      return predicate.predicates.every((item) => evaluatePredicate(schema, document, item, id));

    case "or":
      return predicate.predicates.some((item) => evaluatePredicate(schema, document, item, id));

    case "not":
      return !evaluatePredicate(schema, document, predicate.predicate, id);
  }
}

export function compareRows(
  schema: CollectionDefinition,
  orders: readonly QueryOrder[],
  a: QueryRow,
  b: QueryRow,
): number {
  for (const order of orders) {
    const av = value(schema, a.document, order.field, a.id);
    const bv = value(schema, b.document, order.field, b.id);

    let comparison: number;

    if (av === undefined || bv === undefined)
      comparison = av === bv ? 0 : av === undefined ? -1 : 1;
    else comparison = compareIndexScalars(av, bv);
    if (comparison != 0) return order.direction == "ASC" ? comparison : -comparison;
  }

  return compareIndexScalars(a.id, b.id);
}
