import { assertIndexedAccess } from "./access-policy.js";
import type { CollectionDefinition } from "../../catalog/collection-schema.js";
import type { LogicalQuery, QueryPredicate } from "../model/query.js";
import { validateQuery } from "../validation/query-validator.js";
import { drivingPredicate, planJoins } from "../model/join-schema.js";
import { AccessPathEnumerator, type AccessCandidate } from "./access-path-enumerator.js";
import type { PhysicalPlan } from "./physical-plan.js";

function deepFreeze<T>(value: T): T {
  if (value && typeof value == "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item);
  }

  return value;
}

function best(candidates: readonly AccessCandidate[]): AccessCandidate {
  return [...candidates].sort((a, b) => {
    const tierA = a.rulePriority <= 1 ? a.rulePriority : 2;
    const tierB = b.rulePriority <= 1 ? b.rulePriority : 2;

    const rules =
      tierA - tierB || b.constrainedFields - a.constrainedFields || a.rulePriority - b.rulePriority;

    if (rules) return rules;

    const left = JSON.stringify(a.access);
    const right = JSON.stringify(b.access);

    return left < right ? -1 : left > right ? 1 : 0;
  })[0]!;
}

export class RuleBasedPlanner {
  public constructor(private readonly enumerator = new AccessPathEnumerator()) {}

  public plan(
    query: LogicalQuery,
    catalog: ReadonlyMap<string, CollectionDefinition>,
    limits?: { readonly maxPredicateDepth: number; readonly maxPredicateNodes: number },
  ): PhysicalPlan {
    validateQuery(query, catalog, limits);
    const schema = catalog.get(query.collection)!;
    const joins = planJoins(query, catalog);
    const rootAlias = query.alias ?? query.collection;

    const rootField = (field: string) =>
      field.startsWith(`${rootAlias}.`) ? field.slice(rootAlias.length + 1) : field;

    const pushed = joins.length ? drivingPredicate(query.where, rootAlias) : query.where;

    const accessQuery = joins.length
      ? {
          ...query,
          where: pushed,
          orderBy: query.orderBy
            ?.map((order) => ({ ...order, field: rootField(order.field) }))
            .filter((order) => !order.field.includes(".")),
        }
      : query;

    const selected = this.choose(accessQuery, schema, pushed);

    if (query.accessPolicy === "require-index") assertIndexedAccess(selected.access);
    const required = query.orderBy ?? [];

    const requiresSort =
      required.length > 0 &&
      (!selected.access.deterministicOrdering ||
        selected.access.producedOrdering.length != required.length ||
        selected.access.producedOrdering.some(
          (item, index) =>
            item.field != required[index]!.field || item.direction != required[index]!.direction,
        ));

    return deepFreeze({
      format: 1,
      accessPolicy: query.accessPolicy ?? "allow-scan",
      collection: query.collection,
      ...(query.resultMode ? { resultMode: query.resultMode } : {}),
      ...(joins.length
        ? {
            alias: query.alias ?? query.collection,
            joins,
            ...(pushed ? { drivingPredicate: pushed } : {}),
          }
        : {}),
      access: selected.access,
      appliedPredicates: [],
      ...(query.where ? { residualPredicate: query.where } : {}),
      producedOrdering: selected.access.producedOrdering,
      requiredOrdering: required,
      requiresSort,
      ...(query.limit != null ? { limit: query.limit } : {}),
      ...(query.projection ? { projection: query.projection } : {}),
      metadata: {
        rule: selected.reason,
        rulePriority: selected.rulePriority,
        constrainedFields: selected.constrainedFields,
      },
    });
  }

  private choose(
    query: LogicalQuery,
    schema: CollectionDefinition,
    predicate: QueryPredicate | undefined,
  ): AccessCandidate {
    if (predicate?.type == "or") {
      const branches = predicate.predicates.map((item) =>
        this.choose({ ...query, where: item }, schema, item),
      );

      if (branches.every((item) => item.access.type != "collection-scan"))
        return {
          access: {
            type: "union",
            collection: schema.name,
            inputs: branches.map((item) => item.access),
            producedOrdering: [],
            deterministicOrdering: false,
          },
          rulePriority: 10,
          constrainedFields: branches.reduce((sum, item) => sum + item.constrainedFields, 0),
          reason: "indexed OR union",
        };
    }

    if (predicate?.type == "and") {
      const combined = best(this.enumerator.enumerate(query, schema, predicate));
      if (
        combined.access.type === "empty" ||
        combined.access.type === "primary-lookup" ||
        combined.access.type === "unique-index-lookup"
      )
        return combined;
      // Without cardinality statistics, intersecting row-producing streams can multiply
      // document reads. Prefer one restricting path and retain the complete residual.
      const branches = predicate.predicates.map((item) =>
        this.choose({ ...query, where: item }, schema, item),
      );
      return best([combined, ...branches]);
    }

    return best(this.enumerator.enumerate(query, schema, predicate));
  }
}
