import {
  collectionSchemaSignature,
  type CollectionDefinition,
} from "../../catalog/collection-schema-model.js";
import type { ResourceLimits, ResourceScope } from "../../resources/resource-manager.js";
import type { LogicalQuery } from "../model/query.js";
import type { CollectionStatistics } from "../statistics/statistics.types.js";
import type { ResolvedOptimizerOptions } from "./optimizer-options.js";
import type { PhysicalPlan } from "./physical-plan.js";

export interface PlanningContext {
  readonly authenticatedRanges?: boolean;
  readonly collectionStatistics?: ReadonlyMap<string, CollectionStatistics>;
  readonly catalog: ReadonlyMap<string, CollectionDefinition>;
  readonly generation: string;
  readonly schemaSignature: string;
  readonly statistics?: CollectionStatistics;
  readonly options: ResolvedOptimizerOptions;
  readonly limits: Readonly<ResourceLimits>;
  readonly resources: ResourceScope;
  readonly hasPendingWrites: boolean;
  readonly hasSchemaChanges: boolean;
  readonly protectedSelection: boolean;
  readonly signal?: AbortSignal;
}

export interface QueryPlanner {
  plan(query: LogicalQuery, context: PlanningContext): PhysicalPlan;
}

export function planningContext(
  query: LogicalQuery,
  input: Omit<PlanningContext, "schemaSignature">,
): PlanningContext {
  return Object.freeze({
    ...input,
    schemaSignature: collectionSchemaSignature(input.catalog.get(query.collection)) ?? "",
  });
}
