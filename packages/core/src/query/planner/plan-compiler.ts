import {
  PrimaryKeyOnlyScan,
  SecondaryIndexOnlyScan,
  SecondaryIndexOnlyRangeScan,
  LateMaterialization,
} from "../executor/operators/index-only.js";
import {
  aggregateOrdering,
  covering,
  rowCoverage,
  coveredPredicate,
} from "./relational-planning.js";
import { assertIndexedAccess } from "./access-policy.js";
import {
  primaryColumn,
  fieldDefinition,
  indexFields,
  type CollectionDefinition,
} from "../../catalog/collection-schema-model.js";
import {
  EmptyResult,
  PrimaryMultiLookup,
  PrimaryRangeScan,
  SecondaryMultiLookup,
  CollectionScan,
  Intersection,
  PrimaryLookup,
  SecondaryIndexRangeScan,
  SecondaryIndexScan,
  Union,
  UniqueIndexLookup,
  type OperatorOrdering,
  type QueryOperator,
} from "../executor/operators/operators.js";
import type { PhysicalAccess, PhysicalPlan } from "./physical-plan.js";
import { BatchedIndexJoin } from "../executor/operators/batched-index-join.js";
import { Filter } from "../executor/operators/operators.js";
import { planJoins } from "../model/join-schema.js";
import { validateQuery } from "../validation/query-validator.js";
import { entityRequiredFields } from "./entity-coverage.js";

export class PlanCompiler {
  public compile(
    plan: PhysicalPlan,
    catalog: ReadonlyMap<string, CollectionDefinition>,
  ): QueryOperator {
    if (!plan || plan.format != 1 || typeof plan.collection != "string")
      throw new Error("Invalid physical plan");

    if (plan.limit != null && (!Number.isSafeInteger(plan.limit) || plan.limit < 0))
      throw new Error("Invalid physical plan limit");

    const schema = catalog.get(plan.collection);
    if (!schema) throw new Error(`Physical plan references unknown collection: ${plan.collection}`);

    if (plan.accessPolicy === "require-index") assertIndexedAccess(plan.access);

    validateQuery(
      {
        collection: plan.collection,
        alias: plan.alias,
        joins: plan.joins,
        where: plan.residualPredicate,
        relational: plan.relational,
      },
      catalog,
    );

    if (plan.relational)
      validateQuery(
        {
          collection: plan.collection,
          alias: plan.alias,
          joins: plan.joins,
          where: plan.residualPredicate,
          relational: plan.relational,
          orderBy: plan.requiredOrdering,
          limit: plan.limit,
        },
        catalog,
      );

    const stack = [plan.access];
    const visited = new Set<object>();
    while (stack.length) {
      const node = stack.pop()!;

      if (!node || typeof node !== "object" || visited.has(node) || visited.size > 4096)
        throw new Error("Invalid physical access graph");

      visited.add(node);

      if (
        node.indexOnly &&
        ((!plan.relational && !plan.projection) ||
          !covering(
            {
              collection: plan.collection,
              alias: plan.alias,
              relational: plan.relational,
              where: plan.drivingPredicate ?? plan.residualPredicate,
              joins: plan.joins,
              projection: plan.projection,
              orderBy: plan.relational ? undefined : plan.requiredOrdering,
            },
            schema,
            "index" in node ? node.index : undefined,
            plan.relational
              ? undefined
              : entityRequiredFields(
                  {
                    collection: plan.collection,
                    alias: plan.alias,
                    joins: plan.joins,
                    projection: plan.projection,
                    where: plan.residualPredicate,
                    orderBy: plan.requiredOrdering,
                  },
                  catalog,
                ),
          ))
      )
        throw new Error("Invalid index-only physical coverage");

      if (node.type === "union" || node.type === "intersection") {
        if (!Array.isArray(node.inputs) || !node.inputs.length || node.inputs.length > 4096)
          throw new Error("Invalid physical inputs");

        stack.push(...node.inputs);
      }
    }

    let operator = this.access(plan.access, schema, 0, new Set());

    if (!plan.relational && plan.access.indexOnly) {
      const input = operator;

      operator = {
        name: "EntityIndexOnly",
        ordering: input.ordering,
        async *execute(context) {
          for await (const row of input.execute(context))
            yield {
              ...row,
              document: Object.fromEntries(
                Object.entries(row.document)
                  .filter(([field]) => !fieldDefinition(schema, field)?.primary)
                  .map(([field, value]) => [
                    field,
                    value instanceof Date ? value.toISOString() : value,
                  ]),
              ),
            };
        },
      };
    }

    if (
      (plan.relational || (plan.projection && plan.lateMaterialization)) &&
      !plan.access.indexOnly &&
      (plan.access.type === "secondary-multi-lookup" ||
        plan.access.type === "secondary-index-scan" ||
        plan.access.type === "secondary-index-range-scan" ||
        plan.access.type === "unique-index-lookup") &&
      rowCoverage(
        { collection: plan.collection, where: plan.residualPredicate },
        schema,
        plan.access.index,
      )
    ) {
      const access = plan.access;
      const available = new Set([
        "$id",
        primaryColumn(schema)[0],
        ...indexFields(this.index(schema, access.index)).map((p) => p.field),
      ]);
      let candidates: QueryOperator = new SecondaryIndexOnlyScan(access, {
        fields: aggregateOrdering(access, schema),
        deterministic: true,
      });
      const predicate = coveredPredicate(
        plan.drivingPredicate ?? plan.residualPredicate,
        available,
      );
      if (predicate) candidates = new Filter(candidates, predicate, schema.name);
      operator = new LateMaterialization(candidates, schema.name);
    }

    if (plan.drivingPredicate)
      operator = new Filter(operator, plan.drivingPredicate, plan.collection);

    const validated = planJoins(
      {
        collection: plan.collection,
        alias: plan.alias,
        joins: plan.joins,
        relational: plan.relational,
        where: plan.residualPredicate,
        projection: plan.projection,
        orderBy: plan.requiredOrdering,
        joinBatchSize: plan.joins?.[0]?.batchSize,
        joinCacheEntries: plan.joins?.[0]?.cacheEntries,
      },
      catalog,
    );

    for (let i = 0; i < validated.length; i++) {
      const join = validated[i]!;
      const physical = plan.joins![i]!;

      if (
        join.index !== physical.index ||
        join.indexOnly !== physical.indexOnly ||
        join.scanFallback !== physical.scanFallback ||
        physical.strategy !== "batched-index-join" ||
        physical.batchSize !== join.batchSize ||
        physical.cacheEntries !== join.cacheEntries ||
        physical.sourceCollection !== join.sourceCollection
      )
        throw new Error("Invalid physical join index");

      operator = new BatchedIndexJoin(
        operator,
        plan.collection,
        plan.alias ?? plan.collection,
        join,
      );
    }

    return operator;
  }

  private access(
    access: PhysicalAccess,
    schema: CollectionDefinition,
    depth: number,
    seen: Set<object>,
  ): QueryOperator {
    if (!access || typeof access != "object" || depth > 64 || seen.has(access))
      throw new Error("Invalid or cyclic physical access plan");

    seen.add(access);

    try {
      if (access.collection != schema.name) throw new Error("Physical plan crosses collections");

      const ordering: OperatorOrdering | undefined = access.deterministicOrdering
        ? { fields: access.producedOrdering, deterministic: true }
        : undefined;

      if (access.indexOnly) {
        if (
          access.type === "collection-scan" ||
          access.type === "primary-multi-lookup" ||
          access.type === "primary-range-scan" ||
          access.type === "primary-lookup"
        )
          return new PrimaryKeyOnlyScan(access);
        if (
          access.type === "secondary-multi-lookup" ||
          access.type === "secondary-index-scan" ||
          access.type === "secondary-index-range-scan" ||
          access.type === "unique-index-lookup"
        ) {
          const ordered = { fields: aggregateOrdering(access, schema), deterministic: true };
          return access.type === "secondary-index-range-scan"
            ? new SecondaryIndexOnlyRangeScan(access, ordered)
            : new SecondaryIndexOnlyScan(access, ordered);
        }
        throw new Error("Unsupported index-only access");
      }
      switch (access.type) {
        case "empty":
          return new EmptyResult();
        case "primary-multi-lookup":
          return new PrimaryMultiLookup(schema.name, access.ids);
        case "primary-range-scan":
          return new PrimaryRangeScan(schema.name, access.range);
        case "secondary-multi-lookup":
          this.index(schema, access.index);
          return new SecondaryMultiLookup(schema.name, access.index, access.prefix, access.values);
        case "collection-scan":
          return new CollectionScan(schema.name);

        case "primary-lookup":
          return new PrimaryLookup(schema.name, access.id);

        case "unique-index-lookup": {
          const index = this.index(schema, access.index);
          if (!index.unique || access.values.length != indexFields(index).length)
            throw new Error("Invalid unique-index physical lookup");

          return new UniqueIndexLookup(schema.name, index.name, access.values);
        }

        case "secondary-index-scan":
          this.index(schema, access.index);
          return new SecondaryIndexScan(schema.name, access.index, access.direction, ordering);

        case "secondary-index-range-scan": {
          const index = this.index(schema, access.index);

          if (access.prefix.length > indexFields(index).length)
            throw new Error("Invalid physical compound prefix");

          return new SecondaryIndexRangeScan(
            schema.name,
            access.index,
            { prefix: access.prefix, range: access.range },
            access.direction,
            ordering,
          );
        }

        case "union":
          return new Union(access.inputs.map((item) => this.access(item, schema, depth + 1, seen)));

        case "intersection":
          return new Intersection(
            access.inputs.map((item) => this.access(item, schema, depth + 1, seen)),
          );
        default:
          throw new Error("Unknown physical access operator");
      }
    } finally {
      seen.delete(access);
    }
  }

  private index(schema: CollectionDefinition, name: string) {
    const index = schema.indexes.find((item) => item.name == name);
    if (!index) throw new Error(`Physical plan references unknown index: ${schema.name}/${name}`);
    return index;
  }
}
