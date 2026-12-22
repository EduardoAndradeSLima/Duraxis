import { indexFields, type CollectionDefinition } from "../../catalog/collection-schema-model.js";
import { estimateBytes } from "../../resources/resource-manager.js";
import type { LogicalQuery, QueryPredicate } from "../model/query.js";
import { AccessPathEnumerator, type AccessCandidate } from "./access-path-enumerator.js";
import { estimatePlanCost, type PlanCost, type MaterializationStrategy } from "./cost-model.js";
import type { OptimizationObjective, OptimizerStrategy } from "./optimizer-options.js";
import type { PhysicalAccess, PhysicalPlan } from "./physical-plan.js";
import { PlanCompiler } from "./plan-compiler.js";
import type { PlanningContext, QueryPlanner } from "./query-planner.js";
import { covering, rowCoverage } from "./relational-planning.js";
import { RuleBasedPlanner } from "./rule-based-planner.js";
import { entityCoverage, entityRequiredFields } from "./entity-coverage.js";
import { assertIndexedAccess, IndexRequiredError } from "./access-policy.js";
import { drivingPredicate } from "../model/join-schema.js";
import { rootFieldName } from "./relational-planning.js";
import {
  estimateMaterialization,
  type MaterializationEstimate,
} from "./materialization-estimate.js";
import { estimateJoinWork } from "./join-cost.js";

export interface CandidateDiagnostic {
  readonly id: string;
  readonly access: PhysicalAccess["type"];
  readonly index?: string;
  readonly cost?: PlanCost;
  readonly rejected?: string;
}

export interface OptimizerDiagnostics {
  readonly materializationEstimate?: MaterializationEstimate;
  readonly requestedStrategy: OptimizerStrategy;
  readonly effectiveStrategy: "rule-based" | "cost-based";
  readonly objective: OptimizationObjective;
  readonly statistics: "available" | "missing" | "stale" | "incompatible";
  readonly statisticsConfidence: number;
  readonly candidates: readonly CandidateDiagnostic[];
  readonly selectedCandidate: string;
  readonly shadowCandidate?: string;
  readonly fallbackReason?: string;
  readonly estimatedSavings?: number;
  readonly planningWork: number;
  readonly materialization: MaterializationStrategy;
  readonly materializationReason: string;
}

function complete(
  access: PhysicalAccess,
  query: LogicalQuery,
  schema: CollectionDefinition,
): boolean {
  if (access.type === "union" || access.type === "intersection")
    return access.inputs.every((a) => complete(a, query, schema));

  return !("index" in access) || rowCoverage(query, schema, access.index);
}

function queryWork(predicate: QueryPredicate | undefined): number {
  if (!predicate) return 1;

  if (predicate.type === "and" || predicate.type === "or")
    return 1 + predicate.predicates.reduce((n, p) => n + queryWork(p), 0);

  if (predicate.type === "not") return 1 + queryWork(predicate.predicate);

  return predicate.type === "in" ? 1 + predicate.values.length : 1;
}

export class CostBasedPlanner implements QueryPlanner {
  private readonly baseline = new RuleBasedPlanner();
  private readonly enumerator = new AccessPathEnumerator();
  private readonly compiler = new PlanCompiler();

  public plan(query: LogicalQuery, context: PlanningContext): PhysicalPlan {
    context.signal?.throwIfAborted();

    const base = this.baseline.plan(query, context.catalog, context.limits);

    const baseline =
      context.options.strategy === "cost-based" &&
      !context.protectedSelection &&
      !context.hasSchemaChanges &&
      !query.lock
        ? entityCoverage(base, query, context.catalog)
        : base;

    const options = context.options;

    if (options.strategy === "rule-based") return baseline;

    const statistics = context.statistics;

    const status = !statistics
      ? "missing"
      : statistics.collection !== query.collection ||
          statistics.schemaSignature !== context.schemaSignature
        ? "incompatible"
        : statistics.generation !== context.generation
          ? "stale"
          : "available";

    let planningWork = 0;

    const diagnostic = (
      plan: PhysicalPlan,
      candidates: readonly CandidateDiagnostic[],
      selectedCandidate: string,
      fallbackReason?: string,
      shadowCandidate?: string,
    ): PhysicalPlan => {
      const selectedCost = candidates.find((c) => c.id === selectedCandidate)?.cost;
      const baseCost = candidates[0]?.cost;

      const materialization =
        selectedCost?.materialization ??
        (plan.access.type === "empty" || plan.limit === 0
          ? "none"
          : plan.access.indexOnly
            ? "index-only"
            : "full-document");

      const optimizer: OptimizerDiagnostics = Object.freeze({
        requestedStrategy: options.strategy,
        effectiveStrategy:
          fallbackReason || options.strategy === "shadow" ? "rule-based" : "cost-based",
        objective: options.objective,
        statistics: status,
        statisticsConfidence: status === "available" ? statistics!.confidence : 0,
        candidates: Object.freeze(
          candidates.map((c) =>
            Object.freeze({ ...c, ...(c.cost ? { cost: Object.freeze({ ...c.cost }) } : {}) }),
          ),
        ),
        selectedCandidate,
        ...(shadowCandidate ? { shadowCandidate } : {}),
        ...(fallbackReason ? { fallbackReason } : {}),
        ...(selectedCost && baseCost && baseCost.totalCost > 0
          ? { estimatedSavings: 1 - selectedCost.totalCost / baseCost.totalCost }
          : {}),
        planningWork,
        materialization,
        materializationReason:
          materialization === "index-only"
            ? "Existing index coverage proves all execution fields and relevant rows are available"
            : materialization === "none"
              ? "Query requires no record materialization"
              : "Complete record read; execution evaluates selective retrieval when supported",
      });

      return Object.freeze({ ...plan, optimizer });
    };

    const fallback = (reason: string) => diagnostic(baseline, [], "baseline", reason);

    if (context.protectedSelection || query.lock)
      return fallback("protected or indexed selection retains the Rule-Based planner");

    if (context.hasSchemaChanges)
      return fallback("transaction overlay retains the Rule-Based planner");

    if (["empty", "primary-lookup", "unique-index-lookup"].includes(baseline.access.type))
      return fallback("direct lookup or proven-empty fast path");

    if (status !== "available" || !statistics || statistics.confidence < 0.25)
      return fallback(`statistics ${status === "available" ? "confidence too low" : status}`);

    const schema = context.catalog.get(query.collection)!;

    planningWork =
      queryWork(query.where) *
      Math.max(
        1,
        schema.indexes.reduce((n, i) => n + indexFields(i).length, 0),
      );

    if (planningWork > options.maxPlanningWork) return fallback("planning work budget exceeded");

    if (4 + schema.indexes.length * 3 > options.maxCandidates)
      return fallback("candidate budget exceeded");

    const scope = context.resources.child({
      workingBytes: Math.min(options.maxPlanningBytes, context.limits.maxQueryWorkingBytes),
    });

    try {
      const inputBytes = estimateBytes(query) + estimateBytes(schema) + estimateBytes(statistics);
      const budgetBytes = Math.min(options.maxPlanningBytes, context.limits.maxQueryWorkingBytes);

      if (inputBytes * 4 > budgetBytes) return fallback("planning memory budget exceeded");

      const reservation = scope.reserve({ workingBytes: inputBytes * 4 });

      const accesses: AccessCandidate[] = [
        ...this.enumerator.enumerate(
          {
            ...query,
            where: query.joins?.length
              ? drivingPredicate(query.where, query.alias ?? query.collection)
              : query.where,
            orderBy: query.relational
              ? undefined
              : query.orderBy
                  ?.map((o) => ({ ...o, field: rootFieldName(query, o.field) }))
                  .filter((o) => !o.field.includes(".")),
          },
          schema,
        ),
      ];

      const entityFields = entityRequiredFields(query, context.catalog);

      if (query.relational || entityFields)
        for (const index of schema.indexes)
          if (covering(query, schema, index.name, entityFields))
            accesses.push({
              access: {
                type: "secondary-index-scan",
                collection: schema.name,
                index: index.name,
                direction: "ASC",
                producedOrdering: [],
                deterministicOrdering: true,
              },
              constrainedFields: 0,
              rulePriority: 80,
              reason: "complete covering index",
            });

      if (accesses.length + 1 > options.maxCandidates) return fallback("candidate budget exceeded");

      const costOf = (plan: PhysicalPlan): PlanCost => {
        const materializationOptions =
          options.strategy === "shadow" && plan === baseline
            ? {
                ...options,
                materialization: { ...options.materialization, strategy: "full-document" as const },
              }
            : options;

        const materialization = estimateMaterialization(
          plan,
          query,
          context.catalog,
          statistics,
          materializationOptions,
          context.authenticatedRanges ?? false,
        );

        const root = estimatePlanCost(
          plan,
          query,
          statistics,
          schema,
          options.storageProfile,
          options.objective,
          materialization,
        );

        return plan.joins?.length
          ? estimatePlanCost(
              plan,
              query,
              statistics,
              schema,
              options.storageProfile,
              options.objective,
              materialization,
              estimateJoinWork(plan, root.estimatedRows, context),
            )
          : root;
      };

      const baselineCost = costOf(baseline);

      if (!validCost(baselineCost)) return fallback("non-finite baseline cost estimate");

      const candidates: CandidateDiagnostic[] = [
        {
          id: "baseline",
          access: baseline.access.type,
          ...("index" in baseline.access ? { index: baseline.access.index } : {}),
          cost: baselineCost,
        },
      ];

      let selected = baseline,
        selectedCost = baselineCost,
        selectedId = "baseline";

      const seen = new Set([JSON.stringify(baseline.access)]);

      let usedBytes = inputBytes * 4;

      for (const access of accesses) {
        context.signal?.throwIfAborted();
        planningWork += queryWork(query.where) + schema.indexes.length + 1;

        if (planningWork > options.maxPlanningWork)
          return fallback("planning work budget exceeded");

        const id = `candidate-${candidates.length}`;
        const info = {
          id,
          access: access.access.type,
          ...("index" in access.access ? { index: access.access.index } : {}),
        };

        if (!complete(access.access, query, schema)) {
          candidates.push({
            ...info,
            rejected: "secondary index cannot prove complete row coverage",
          });

          continue;
        }
        if (query.accessPolicy === "require-index") {
          try {
            assertIndexedAccess(access.access);
          } catch (error) {
            if (!(error instanceof IndexRequiredError)) throw error;

            candidates.push({
              ...info,
              rejected: "access policy prohibits unrestricted traversal",
            });

            continue;
          }
        }

        const plan = entityCoverage(
          this.baseline.planCandidate(query, context.catalog, access, context.limits),
          query,
          context.catalog,
        );

        const fingerprint = JSON.stringify(plan.access);

        if (seen.has(fingerprint)) continue;

        seen.add(fingerprint);

        usedBytes += estimateBytes(plan) * 2;

        if (usedBytes > budgetBytes) return fallback("planning memory budget exceeded");

        reservation.resize({ workingBytes: usedBytes });

        this.compiler.compile(plan, context.catalog);

        const cost = costOf(plan);

        if (!validCost(cost)) return fallback("non-finite candidate cost estimate");

        candidates.push({ ...info, cost });

        if (
          cost.totalCost < selectedCost.totalCost &&
          cost.totalCost <
            baselineCost.totalCost * (1 - options.minimumImprovement * (2 - cost.confidence))
        ) {
          selected = plan;
          selectedCost = cost;
          selectedId = id;
        }
      }

      if (options.strategy === "shadow")
        return diagnostic(baseline, candidates, "baseline", undefined, selectedId);

      return diagnostic(selected, candidates, selectedId);
    } finally {
      scope.close();
    }
  }
}

function validCost(cost: PlanCost): boolean {
  return Object.values(cost).every((v) => typeof v !== "number" || (Number.isFinite(v) && v >= 0));
}
