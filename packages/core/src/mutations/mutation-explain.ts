import { assertIndexedAccess } from "../query/planner/access-policy.js";
import type { ExplainResult, PhysicalPlan } from "../query/planner/physical-plan.js";
import { explainPhysicalPlan } from "../query/planner/explain.js";
export interface MutationExplainResult extends ExplainResult {
  readonly operation: "update" | "delete";
  readonly collection: string;
  readonly accessPolicy: "require-index";
  readonly accessPath: string;
  readonly fullCollectionScan: false;
  readonly fullIndexScan: false;
  readonly expectedLockStrategy: "optimistic-conflict-detection" | "record-ownership";
  readonly limitations: readonly string[];
}
export function explainMutationPlan(
  plan: PhysicalPlan,
  operation: "update" | "delete",
  pessimistic = false,
): MutationExplainResult {
  assertIndexedAccess(plan.access);
  return {
    ...explainPhysicalPlan(plan),
    operation,
    collection: plan.collection,
    accessPolicy: "require-index",
    accessPath: plan.access.type,
    fullCollectionScan: false,
    fullIndexScan: false,
    expectedLockStrategy: pessimistic ? "record-ownership" : "optimistic-conflict-detection",
    limitations: [
      "No range locks; predicate conflicts use conservative snapshot validation",
      "Selection and pending writes are bounded by transaction resource limits",
    ],
  };
}
