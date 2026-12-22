import type { IndexStorageStrategy } from "../../contracts/index-storage-strategy.js";
import type { AdaptiveIndexOptions } from "../../physical-storage-options.js";
import {
  STORAGE_COST_PROFILES,
  type OptimizationObjective,
  type StorageCostProfile,
} from "../../../query/planner/optimizer-options.js";
import { createAdaptiveIndexStrategy } from "./indexes.js";
import { choosePhysicalDesign, type PhysicalDecision } from "./physical-design-optimizer.js";
import type { PhysicalObservations } from "./workload.js";
import type { IndexPageCodec, IndexPagePolicy } from "../../contracts/index-storage-strategy.js";
import { sha256 } from "../../../integrity/integrity.js";
import { normalizeIndexPagePolicy } from "./index-policy.js";

function samePolicy(left: IndexPagePolicy, right: IndexPagePolicy): boolean {
  const a = normalizeIndexPagePolicy(left),
    b = normalizeIndexPagePolicy(right);
  return (
    a.maxKeys === b.maxKeys &&
    a.maxNodeBytes === b.maxNodeBytes &&
    a.leafBytes === b.leafBytes &&
    a.internalBytes === b.internalBytes &&
    a.targetOccupancy === b.targetOccupancy
  );
}

export function createAdaptiveIndexes(
  options: AdaptiveIndexOptions = {},
  profile: StorageCostProfile = STORAGE_COST_PROFILES.disk,
  objective: OptimizationObjective = "balanced",
  report?: (name: string, decision: PhysicalDecision) => void,
  name = "coordination",
  observe?: (
    name: string,
    event: Parameters<NonNullable<IndexStorageStrategy["observe"]>>[0],
  ) => void,
  statistics?: (name: string) => Readonly<PhysicalObservations>,
  pages?: IndexPageCodec,
  references?: { nodePolicy(reference: string): IndexPagePolicy },
): IndexStorageStrategy {
  if (!references?.nodePolicy)
    throw new TypeError("APSE indexes require codec-backed node references");
  if (!pages) throw new TypeError("APSE indexes require an injected page codec");
  const defaults = options;

  options = { ...options, ...options.overrides?.[name] };

  if (
    (options.policy !== undefined && !["fixed", "adaptive"].includes(options.policy)) ||
    (options.maintenance && options.maintenance.mode !== "manual")
  )
    throw new Error("Unsupported APSE index maintenance/policy");

  const min = options.pageBytes?.min ?? 4096,
    max = options.pageBytes?.max ?? 262144,
    target = options.pageBytes?.target ?? Math.min(max, Math.max(min, 16384));

  if (
    ![min, max, target].every(
      (value) => Number.isSafeInteger(value) && value >= 256 && value <= 1024 * 1024,
    ) ||
    min > target ||
    target > max
  )
    throw new Error("Invalid APSE page byte limits");

  const policy = normalizeIndexPagePolicy({
    maxKeys: options.maxEntries ?? 4096,
    maxNodeBytes: max,
    leafBytes: options.leafBytes ?? target,
    internalBytes: options.internalBytes ?? target,
    targetOccupancy: options.targetOccupancy ?? 0.75,
  });

  const base = createAdaptiveIndexStrategy(policy, pages);

  return {
    ...base,
    validateNodePolicy(reference, node) {
      const policy = normalizeIndexPagePolicy(references.nodePolicy(reference));

      if (node.keys.length > policy.maxKeys || base.pages.measure(node) > policy.maxNodeBytes)
        throw new Error("APSE page exceeds authenticated policy");

      if (
        node.type === "internal" &&
        node.children.some((child) => !samePolicy(policy, references.nodePolicy(child)))
      )
        throw new Error("Mixed APSE page policies in one tree");
    },
    withPolicy(requested) {
      return createAdaptiveIndexStrategy(normalizeIndexPagePolicy(requested), pages);
    },
    candidatePolicies() {
      return [...new Set([min, target, max])].map((size) =>
        normalizeIndexPagePolicy({
          ...policy,
          leafBytes: Math.min(size, options.leafBytes ?? size),
          internalBytes: Math.min(size, options.internalBytes ?? size),
        }),
      );
    },
    planReorganization(root, requested, input) {
      const current = normalizeIndexPagePolicy(references.nodePolicy(root)),
        observed = statistics?.(name),
        samples = observed?.samples ?? 0;

      const candidates = (Array.isArray(requested) ? requested : [requested]).map((candidate) =>
        normalizeIndexPagePolicy(candidate),
      );
      if (
        candidates.some((candidate) => candidate.maxNodeBytes < min || candidate.maxNodeBytes > max)
      )
        throw new RangeError("Reorganization policy exceeds configured page limits");

      const decision = choosePhysicalDesign(
        [current, ...candidates],
        {
          samples,
          confidence: Math.min(0.95, samples / 128),
          entries: input.entries,
          entryBytes: input.entryBytes,
          ...(observed?.sizeSamples ? { keyBytes: observed.keyBytes } : {}),
          pointReads: observed?.pointReads ?? 0,
          rangeRows: observed?.rangeRows ?? 0,
          writes: observed?.writes ?? 0,
          cacheHitRate:
            observed && observed.cacheHits + observed.cacheMisses
              ? observed.cacheHits / (observed.cacheHits + observed.cacheMisses)
              : 0,
          horizonOperations: input.horizon,
          ...(input.horizonMonths === undefined ? {} : { horizonMonths: input.horizonMonths }),
          maintenanceBytes: input.maintenanceBytes,
        },
        profile,
        objective,
        {
          current: sha256(Buffer.from(JSON.stringify(current))),
          elapsedMs: input.elapsedMs,
          maintenanceBudgetBytes: input.maxBytes,
          writeRequestPriceUsd: profile.writeRequestPriceUsd,
        },
      );

      report?.(name, decision);

      return {
        approved: decision.reorganize,
        policy: decision.policy,
        reason: decision.reason,
        confidence: decision.confidence,
        expectedBenefit: decision.expectedBenefit,
        candidates: decision.candidates,
      };
    },
    observe(event) {
      observe?.(name, event);
    },
    forIndex(index) {
      const override = defaults.overrides?.[index];

      return createAdaptiveIndexes(
        { ...defaults, ...override, overrides: undefined },
        profile,
        objective,
        report,
        index,
        observe,
        statistics,
        pages,
        references,
      );
    },
    forRoot(root, entryBytes = 128) {
      if (root)
        return createAdaptiveIndexStrategy(
          normalizeIndexPagePolicy(references.nodePolicy(root)),
          pages,
        );

      const candidates = [policy];

      if (options.policy === "adaptive")
        for (const size of [min, max])
          if (size !== target)
            candidates.push(
              normalizeIndexPagePolicy({
                ...policy,
                leafBytes: Math.min(size, options.leafBytes ?? size),
                internalBytes: Math.min(size, options.internalBytes ?? size),
              }),
            );

      const decision = choosePhysicalDesign(
        candidates,
        {
          samples: 0,
          confidence: 0,
          entries: 1,
          entryBytes,
          pointReads: 1,
          rangeRows: 0,
          writes: 1,
          cacheHitRate: 0,
          horizonOperations: 10000,
          maintenanceBytes: 0,
        },
        profile,
        objective,
      );
      report?.(name, decision);
      return createAdaptiveIndexStrategy(decision.policy, pages);
    },
  };
}
