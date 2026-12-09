import type {
  PhysicalAccess,
  PhysicalPlan,
  ExplainResult,
  ExecutionOperatorDescription,
} from "./physical-plan.js";

function inspect(access: PhysicalAccess, indexes: Set<string>, operators: string[]): void {
  operators.push(
    access.indexOnly
      ? access.type === "collection-scan" || access.type.startsWith("primary")
        ? "primary-key-only-scan"
        : access.type === "secondary-index-range-scan"
          ? "index-only-range-scan"
          : "index-only-scan"
      : access.type,
  );
  if ("index" in access) indexes.add(access.index);

  if (access.type == "union" || access.type == "intersection")
    for (const input of access.inputs) inspect(input, indexes, operators);
}

export function explainPhysicalPlan(plan: PhysicalPlan): ExplainResult {
  const indexes = new Set<string>();
  const operators: string[] = [];

  inspect(plan.access, indexes, operators);

  let operatorTree: ExecutionOperatorDescription = {
    operator: operators[0]!,
    collection: plan.collection,
    alias: plan.alias,
  };

  const wrap = (operator: string) => {
    operatorTree = { operator, input: operatorTree };
  };

  if (plan.lateMaterialization && !plan.access.indexOnly && "index" in plan.access) {
    operators.push("late-materialization");
    wrap("late-materialization");
  }

  if (plan.drivingPredicate) {
    operators.push("driving-filter");
    wrap("driving-filter");
  }

  for (const join of plan.joins ?? []) {
    indexes.add(`${join.collection}/${join.index}`);
    const name = `${join.type}:${join.scanFallback ? "batched-scan-join" : join.indexOnly ? "index-only-batched-index-join" : join.indexPredicate ? "late-materialized-batched-index-join" : "batched-index-join"}`;
    operators.push(name);
    operatorTree = {
      operator: name,
      collection: join.collection,
      alias: join.alias,
      input: operatorTree,
    };
  }

  if (plan.residualPredicate) {
    operators.push("filter");
    wrap("filter");
  }

  if (plan.joins?.length && plan.resultMode === "roots") {
    operators.push("joined-roots");
    wrap("joined-roots");
  }

  if (plan.joins?.length && plan.resultMode === "root-ids") {
    operators.push("distinct-root-ids");
    wrap("distinct-root-ids");
  }

  if (plan.boundary) {
    operators.push("index-boundary");
    wrap("index-boundary");
  }

  if (plan.relational) {
    const aggregate =
      plan.aggregationStrategy === "projection"
        ? "projection"
        : plan.aggregationStrategy === "streaming"
          ? "streaming-group-aggregate"
          : `${plan.aggregationStrategy}-aggregate`;
    operators.push(aggregate);
    wrap(aggregate);
    if (plan.relational.having) {
      operators.push("having");
      wrap("having");
    }
    if (plan.relational.distinct) {
      operators.push(`${plan.distinctStrategy}-distinct`);
      wrap(`${plan.distinctStrategy}-distinct`);
    }
  }
  if (plan.requiresSort) wrap(plan.relational && plan.limit !== undefined ? "top-k" : "sort");
  if (plan.limit != null) wrap("limit");
  if (plan.projection) wrap("projection");

  if (plan.requiresSort)
    operators.push(plan.relational && plan.limit !== undefined ? "top-k" : "sort");
  if (plan.limit != null) operators.push("limit");
  if (plan.projection) operators.push("projection");

  return {
    plan,
    ...(plan.optimizer ? { optimizer: plan.optimizer } : {}),
    ...(plan.relational
      ? {
          aggregationStrategy: plan.aggregationStrategy,
          distinctStrategy: plan.distinctStrategy,
          lateMaterialization: plan.lateMaterialization,
          indexOnly: plan.indexOnly,
          documentFetchRequired: !plan.indexOnly,
          requiredFields: plan.requiredFields,
          groupingOrder: plan.relational.groupBy ?? [],
          boundaryOptimization: plan.boundary,
          topK: plan.requiresSort && plan.limit !== undefined,
        }
      : {}),
    operatorTree,
    materialization: [
      ...(plan.joins?.length ? ["bounded join batches and LRU caches"] : []),
      ...(plan.resultMode === "roots" && plan.joins?.length ? ["one complete root graph"] : []),
      ...(plan.relational && plan.aggregationStrategy === "hash"
        ? ["resource-bounded group states"]
        : []),
      ...(plan.relational?.distinct
        ? [
            plan.distinctStrategy === "streaming"
              ? "one previous distinct key"
              : "resource-bounded distinct keys",
          ]
        : []),
      ...(plan.requiresSort
        ? [
            plan.relational
              ? plan.limit !== undefined
                ? "bounded Top-K heap"
                : "resource-bounded result sort"
              : "global sort with configured spill policy",
          ]
        : []),
    ],
    selectedIndexes: [...indexes].sort(),
    operators,
    residualFilter: plan.residualPredicate ?? null,
  };
}
