import {
  fieldDefinition,
  type CollectionDefinition,
  type IndexScalar,
} from "../../catalog/collection-schema-model.js";
import { compareIndexScalars } from "../../indexes/index-key.js";
import type { QueryPredicate } from "../model/query.js";

export interface FieldConstraint {
  readonly field: string;
  readonly hasEquality: boolean;
  readonly equality?: IndexScalar;
  readonly in?: readonly IndexScalar[];
  readonly gt?: IndexScalar;
  readonly gte?: IndexScalar;
  readonly lt?: IndexScalar;
  readonly lte?: IndexScalar;
  readonly predicates: readonly QueryPredicate[];
}

export interface PredicateAnalysis {
  readonly unsatisfiable?: boolean;
  readonly constraints: ReadonlyMap<string, FieldConstraint>;
  readonly conjuncts: readonly QueryPredicate[];
}

function normalized(schema: CollectionDefinition, field: string, value: IndexScalar): IndexScalar {
  return fieldDefinition(schema, field)?.type == "date" && typeof value == "string"
    ? new Date(value)
    : value;
}

function strongerLower(
  current: { value: IndexScalar; inclusive: boolean } | undefined,
  candidate: { value: IndexScalar; inclusive: boolean },
) {
  if (!current) return candidate;

  const comparison = compareIndexScalars(candidate.value, current.value);
  if (comparison > 0 || (comparison == 0 && !candidate.inclusive)) return candidate;

  return current;
}

function strongerUpper(
  current: { value: IndexScalar; inclusive: boolean } | undefined,
  candidate: { value: IndexScalar; inclusive: boolean },
) {
  if (!current) return candidate;

  const comparison = compareIndexScalars(candidate.value, current.value);
  if (comparison < 0 || (comparison == 0 && !candidate.inclusive)) return candidate;

  return current;
}

export class PredicateAnalyzer {
  public analyze(
    predicate: QueryPredicate | undefined,
    schema: CollectionDefinition,
  ): PredicateAnalysis {
    if (!predicate) return { constraints: new Map(), conjuncts: [] };

    const conjuncts = this.flattenAnd(predicate);

    const mutable = new Map<
      string,
      {
        hasEquality: boolean;
        equality?: IndexScalar;
        in?: readonly IndexScalar[];
        lower?: { value: IndexScalar; inclusive: boolean };
        upper?: { value: IndexScalar; inclusive: boolean };
        predicates: QueryPredicate[];
      }
    >();

    let unsatisfiable = false;
    for (const item of conjuncts) {
      let field: string | undefined;
      if (item.type == "comparison" || item.type == "in" || item.type == "isNull")
        field = item.field;

      if (!field) continue;

      const target = mutable.get(field) ?? { hasEquality: false, predicates: [] };

      target.predicates.push(item);

      if (item.type == "isNull") {
        if (target.hasEquality && target.equality !== null) unsatisfiable = true;
        target.hasEquality = true;
        target.equality = null;
      } else if (item.type == "in") {
        const values = item.values.map((value) => normalized(schema, field!, value));
        target.in = target.in
          ? values.filter((value) =>
              target.in!.some((previous) => compareIndexScalars(value, previous) === 0),
            )
          : values;
      } else if (item.type == "comparison" && item.operator == "eq") {
        const value = normalized(schema, field, item.value);
        if (target.hasEquality && compareIndexScalars(target.equality!, value) !== 0)
          unsatisfiable = true;
        target.hasEquality = true;
        target.equality = value;
      } else if (item.type == "comparison" && (item.operator == "gt" || item.operator == "gte")) {
        target.lower = strongerLower(target.lower, {
          value: normalized(schema, field, item.value),
          inclusive: item.operator == "gte",
        });
      } else if (item.type == "comparison" && (item.operator == "lt" || item.operator == "lte")) {
        target.upper = strongerUpper(target.upper, {
          value: normalized(schema, field, item.value),
          inclusive: item.operator == "lte",
        });
      }

      mutable.set(field, target);
    }

    const constraints = new Map<string, FieldConstraint>();

    for (const [field, value] of mutable)
      constraints.set(field, {
        field,
        hasEquality: value.hasEquality,
        ...(value.hasEquality ? { equality: value.equality } : {}),
        ...(value.in ? { in: value.in } : {}),
        ...(value.lower
          ? value.lower.inclusive
            ? { gte: value.lower.value }
            : { gt: value.lower.value }
          : {}),
        ...(value.upper
          ? value.upper.inclusive
            ? { lte: value.upper.value }
            : { lt: value.upper.value }
          : {}),
        predicates: value.predicates,
      });

    for (const value of mutable.values()) {
      const fits = (candidate: IndexScalar) =>
        (!value.lower ||
          (value.lower.inclusive
            ? compareIndexScalars(candidate, value.lower.value) >= 0
            : compareIndexScalars(candidate, value.lower.value) > 0)) &&
        (!value.upper ||
          (value.upper.inclusive
            ? compareIndexScalars(candidate, value.upper.value) <= 0
            : compareIndexScalars(candidate, value.upper.value) < 0));
      if (value.lower && value.upper) {
        const comparison = compareIndexScalars(value.lower.value, value.upper.value);
        if (
          comparison > 0 ||
          (comparison === 0 && (!value.lower.inclusive || !value.upper.inclusive))
        )
          unsatisfiable = true;
      }
      if (
        value.hasEquality &&
        (!fits(value.equality!) ||
          (value.in && !value.in.some((item) => compareIndexScalars(item, value.equality!) === 0)))
      )
        unsatisfiable = true;
      if (value.in && !value.in.some(fits)) unsatisfiable = true;
    }
    return { constraints, conjuncts, unsatisfiable };
  }

  private flattenAnd(predicate: QueryPredicate): QueryPredicate[] {
    if (predicate.type != "and") return [predicate];

    const result: QueryPredicate[] = [];

    for (const item of predicate.predicates) {
      const nested = this.flattenAnd(item);
      result.push(...nested);
    }

    return result;
  }
}
