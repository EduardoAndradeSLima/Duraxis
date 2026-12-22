import type { CollectionDefinition } from "../../catalog/collection-schema-model.js";
import type { LogicalQuery } from "../model/query.js";
import type { PhysicalPlan } from "./physical-plan.js";
import { fieldRequirements } from "./field-requirements.js";
import { covering, rowCoverage } from "./relational-planning.js";

export function entityRequiredFields(
  query: LogicalQuery,
  catalog: ReadonlyMap<string, CollectionDefinition>,
): readonly string[] | undefined {
  if (query.relational || !query.projection || query.joins?.length) return undefined;

  const required = fieldRequirements(query, catalog)[0]!;

  return required.requiresFullDocument ? undefined : required.fields;
}

export function entityCoverage(
  plan: PhysicalPlan,
  query: LogicalQuery,
  catalog: ReadonlyMap<string, CollectionDefinition>,
): PhysicalPlan {
  const required = entityRequiredFields(query, catalog);

  if (
    !required ||
    plan.access.type === "empty" ||
    plan.access.type === "union" ||
    plan.access.type === "intersection"
  )
    return plan;

  const schema = catalog.get(query.collection)!;

  if (!covering(query, schema, "index" in plan.access ? plan.access.index : undefined, required))
    return "index" in plan.access && rowCoverage(query, schema, plan.access.index)
      ? Object.freeze({ ...plan, lateMaterialization: true })
      : plan;

  return Object.freeze({
    ...plan,
    access: Object.freeze({ ...plan.access, indexOnly: true }),
    indexOnly: true,
    requiredFields: required,
    ...(plan.optimizer
      ? {
          optimizer: Object.freeze({
            ...plan.optimizer,
            materialization: "index-only" as const,
            materializationReason:
              "Every selected and execution field is available from a complete index",
          }),
        }
      : {}),
  });
}
