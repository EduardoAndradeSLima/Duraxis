import { type CollectionDefinition } from "../../catalog/collection-schema-model.js";
import type { LogicalQuery } from "../model/query.js";
import type { CollectionStatistics } from "../statistics/statistics.types.js";
import { fieldRequirements, type FieldRequirements } from "./field-requirements.js";
import { materializationCost, type MaterializationCost } from "./materialization-cost.js";
import type { ResolvedOptimizerOptions } from "./optimizer-options.js";
import type { PhysicalPlan } from "./physical-plan.js";

export interface MaterializationEstimate {
  readonly strategy:
    "none" | "index-only" | "full-document" | "projected-record" | "combined" | "adaptive";
  readonly reason: string;
  readonly requirements: readonly FieldRequirements[];
  readonly alternatives: readonly MaterializationCost[];
  readonly requestsPerDocument: number;
  readonly bytesPerDocument: number;
}

export function estimateMaterialization(
  plan: PhysicalPlan,
  query: LogicalQuery,
  catalog: ReadonlyMap<string, CollectionDefinition>,
  statistics: CollectionStatistics | undefined,
  options: ResolvedOptimizerOptions,
  ranges: boolean,
): MaterializationEstimate {
  const requirements = fieldRequirements(query, catalog);

  const required = requirements[0]!;

  const whole = materializationCost(
    "full-document",
    1,
    statistics?.averageRecordBytes || 1024,
    options.storageProfile,
    options.objective,
  );

  const base = {
    requirements,
    alternatives: [whole],
    requestsPerDocument: 1,
    bytesPerDocument: whole.physicalBytesRead,
  };

  if (plan.access.type === "empty" || plan.limit === 0)
    return {
      ...base,
      strategy: "none",
      reason: "No records required",
      alternatives: [],
      requestsPerDocument: 0,
      bytesPerDocument: 0,
    };

  if (plan.access.indexOnly)
    return {
      ...base,
      strategy: "index-only",
      reason: "Index coverage proves every execution field and relevant row is available",
      alternatives: [],
      requestsPerDocument: 0,
      bytesPerDocument: 0,
    };

  if (
    !ranges ||
    required.requiresFullDocument ||
    options.materialization.strategy === "full-document"
  )
    return {
      ...base,
      strategy: "full-document",
      reason: required.requiresFullDocument
        ? "Complete entity required"
        : !ranges
          ? "Driver has no authenticated native ranges"
          : "Complete-read policy",
    };

  return {
    ...base,
    strategy: "adaptive",
    reason:
      "Physical encoding and field placement are unknown; ranking uses complete reads and execution adapts to each authenticated reference",
  };
}
