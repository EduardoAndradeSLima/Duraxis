import {
  requiredFields,
  covering,
  rowCoverage,
  aggregateOrdering,
  rootFieldName,
  distinctStrategy,
} from "./relational-planning.js";
import { assertIndexedAccess } from "./access-policy.js";
import { fieldDefinition } from "../../catalog/collection-schema-model.js";
import type { CollectionDefinition } from "../../catalog/collection-schema-model.js";
import type { LogicalQuery, QueryPredicate } from "../model/query.js";
import { validateQuery } from "../validation/query-validator.js";
import { drivingPredicate, planJoins } from "../model/join-schema.js";
import { AccessPathEnumerator, type AccessCandidate } from "./access-path-enumerator.js";
import type { PhysicalAccess, PhysicalPlan } from "./physical-plan.js";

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
    return this.buildPlan(query, catalog, limits);
  }

  public planCandidate(
    query: LogicalQuery,
    catalog: ReadonlyMap<string, CollectionDefinition>,
    candidate: AccessCandidate,
    limits?: { readonly maxPredicateDepth: number; readonly maxPredicateNodes: number },
  ): PhysicalPlan {
    return this.buildPlan(query, catalog, limits, candidate);
  }

  private buildPlan(
    query: LogicalQuery,
    catalog: ReadonlyMap<string, CollectionDefinition>,
    limits?: { readonly maxPredicateDepth: number; readonly maxPredicateNodes: number },
    candidate?: AccessCandidate,
  ): PhysicalPlan {
    validateQuery(query, catalog, limits);

    const schema = catalog.get(query.collection)!;
    const joins = planJoins(query, catalog);
    const rootAlias = query.alias ?? query.collection;

    const rootField = (field: string) => rootFieldName(query, field);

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

    const coverageQuery = joins.length ? { ...query, where: pushed } : query;

    let selected =
      candidate ??
      this.choose(
        query.relational ? { ...accessQuery, orderBy: undefined } : accessQuery,
        schema,
        pushed,
      );

    if (query.relational) {
      if (!candidate) {
        const candidates = this.enumerator.enumerate(
          { ...accessQuery, orderBy: undefined },
          schema,
          pushed,
        );

        if (selected.access.type === "collection-scan") {
          const scans = schema.indexes
            .filter((index) => covering(coverageQuery, schema, index.name))
            .map((index) => ({
              access: {
                type: "secondary-index-scan" as const,
                collection: schema.name,
                index: index.name,
                direction: "ASC" as const,
                producedOrdering: [],
                deterministicOrdering: true,
              },
              rulePriority: 80,
              constrainedFields: 0,
              reason: "complete covering index",
            }));

          if (!covering(coverageQuery, schema) && scans.length)
            selected = scans.sort((a, b) => {
              const wanted = rootField(
                query.relational!.groupBy?.[0] ?? query.relational!.select[0]?.field ?? "",
              );

              return (
                Number(aggregateOrdering(b.access, schema)[0]?.field === wanted) -
                  Number(aggregateOrdering(a.access, schema)[0]?.field === wanted) ||
                (a.access.index < b.access.index ? -1 : a.access.index > b.access.index ? 1 : 0)
              );
            })[0]!;
        } else {
          const alternatives = candidates.filter(
            (c) =>
              c.constrainedFields >= selected.constrainedFields &&
              covering(coverageQuery, schema, "index" in c.access ? c.access.index : undefined),
          );

          if (
            alternatives.length &&
            !covering(
              coverageQuery,
              schema,
              "index" in selected.access ? selected.access.index : undefined,
            )
          )
            selected = best(alternatives);
        }
      }

      const complete = (access: PhysicalAccess): boolean => {
        if (access.type === "union" || access.type === "intersection")
          return access.inputs.every(complete);

        return !("index" in access) || rowCoverage(coverageQuery, schema, access.index);
      };

      if (!complete(selected.access))
        selected = {
          access: {
            type: "collection-scan",
            collection: schema.name,
            producedOrdering: [],
            deterministicOrdering: false,
          },
          constrainedFields: 0,
          rulePriority: 100,
          reason: "incomplete secondary branch coverage",
        };

      if ("index" in selected.access && !rowCoverage(coverageQuery, schema, selected.access.index))
        selected = {
          access: {
            type: "collection-scan",
            collection: schema.name,
            producedOrdering: [],
            deterministicOrdering: false,
          },
          constrainedFields: 0,
          rulePriority: 100,
          reason: "secondary index cannot prove complete row coverage",
        };

      const only = query.relational.select.length === 1 ? query.relational.select[0] : undefined;

      if (
        only?.type === "aggregate" &&
        ["min", "max"].includes(only.function) &&
        !query.relational.groupBy?.length &&
        (selected.access.type === "secondary-index-scan" ||
          selected.access.type === "secondary-index-range-scan")
      ) {
        const ordered = aggregateOrdering(selected.access, schema)[0];

        if (ordered?.field === rootField(only.field))
          selected = {
            ...selected,
            access: {
              ...selected.access,
              direction: (
                only.function === "min" ? ordered.direction === "ASC" : ordered.direction === "DESC"
              )
                ? "ASC"
                : "DESC",
            },
          };
      }

      const supported = [
        "collection-scan",
        "primary-range-scan",
        "primary-multi-lookup",
        "primary-lookup",
        "secondary-multi-lookup",
        "secondary-index-scan",
        "secondary-index-range-scan",
        "unique-index-lookup",
      ].includes(selected.access.type);

      if (
        supported &&
        covering(
          coverageQuery,
          schema,
          "index" in selected.access ? selected.access.index : undefined,
        )
      )
        selected = { ...selected, access: { ...selected.access, indexOnly: true } };

      if (
        selected.access.indexOnly &&
        (selected.access.type === "collection-scan" ||
          selected.access.type === "primary-range-scan")
      ) {
        const groups = query.relational.groupBy ?? [];
        const first = query.relational.select[0];

        const keyField =
          groups.length === 1 && fieldDefinition(schema, rootField(groups[0]!))?.primary
            ? rootField(groups[0]!)
            : first && fieldDefinition(schema, rootField(first.field))?.primary
              ? rootField(first.field)
              : "$id";

        const direction =
          only?.type === "aggregate" && only.function === "max"
            ? ("DESC" as const)
            : ("ASC" as const);

        selected = {
          ...selected,
          access: {
            ...selected.access,
            scanDirection: direction,
            producedOrdering: [{ field: keyField, direction }],
            deterministicOrdering: true,
          },
        };
      }
    }

    if (query.accessPolicy === "require-index") assertIndexedAccess(selected.access);

    const required = query.orderBy ?? [];

    const requiresSort =
      required.length > 0 &&
      (query.relational !== undefined ||
        !selected.access.deterministicOrdering ||
        selected.access.producedOrdering.length != required.length ||
        selected.access.producedOrdering.some(
          (item, index) =>
            item.field != required[index]!.field || item.direction != required[index]!.direction,
        ));

    return deepFreeze({
      format: 1,
      ...(query.relational
        ? {
            lateMaterialization:
              joins.some((join) => join.indexPredicate !== undefined) ||
              (!selected.access.indexOnly &&
                [
                  "secondary-multi-lookup",
                  "secondary-index-scan",
                  "secondary-index-range-scan",
                  "unique-index-lookup",
                ].includes(selected.access.type)),
            ...(query.relational.distinct
              ? {
                  distinctStrategy: distinctStrategy(
                    query,
                    aggregateOrdering(selected.access, schema),
                  ),
                }
              : {}),
            requiredFields: requiredFields(query),
            indexOnly:
              selected.access.indexOnly === true && joins.every((join) => join.indexOnly === true),
            aggregationStrategy: !query.relational.groupBy?.length
              ? query.relational.select.some((e) => e.type === "aggregate")
                ? ("global" as const)
                : ("projection" as const)
              : query.relational.groupBy.every(
                    (field, i) =>
                      aggregateOrdering(selected.access, schema)[i]?.field === rootField(field),
                  )
                ? ("streaming" as const)
                : ("hash" as const),
          }
        : {}),
      ...(query.relational
        ? {
            relational: query.relational,
            ...(!query.relational.groupBy?.length &&
            query.relational.select.length === 1 &&
            query.relational.select[0]?.type === "aggregate" &&
            ["min", "max"].includes(query.relational.select[0].function) &&
            aggregateOrdering(selected.access, schema)[0]?.field ===
              rootField(query.relational.select[0].field)
              ? { boundary: query.relational.select[0].function as "min" | "max" }
              : {}),
          }
        : {}),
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
      const branches = predicate.predicates.map((item) =>
        this.choose({ ...query, where: item }, schema, item),
      );
      return best([combined, ...branches]);
    }

    return best(this.enumerator.enumerate(query, schema, predicate));
  }
}
