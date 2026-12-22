import type {
  OptimizationObjective,
  StorageCostProfile,
} from "../../../query/planner/optimizer-options.js";
import type { IndexPagePolicy } from "../../contracts/index-storage-strategy.js";
import { normalizeIndexPagePolicy } from "./index-policy.js";
import { sha256 } from "../../../integrity/integrity.js";

export interface PhysicalWorkload {
  readonly samples: number;
  readonly keyBytes?: number;
  readonly horizonMonths?: number;
  readonly confidence: number;
  readonly entries: number;
  readonly entryBytes: number;
  readonly pointReads: number;
  readonly rangeRows: number;
  readonly writes: number;
  readonly cacheHitRate: number;
  readonly horizonOperations: number;
  readonly maintenanceBytes: number;
}

export interface PhysicalDecision {
  readonly policy: IndexPagePolicy;
  readonly currentPolicy?: IndexPagePolicy;
  readonly identity: string;
  readonly reason: string;
  readonly confidence: number;
  readonly expectedBenefit: number;
  readonly candidates: readonly {
    readonly identity: string;
    readonly policy: IndexPagePolicy;
    readonly score: number;
    readonly readRequests: number;
    readonly writeRequests: number;
    readonly bytes: number;
    readonly cpuWork: number;
    readonly memoryBytes: number;
    readonly fanout: number;
    readonly height: number;
    readonly persistedBytes: number;
    readonly retentionCostUsd?: number;
    readonly monetaryCostUsd?: number;
  }[];
  readonly reorganize: boolean;
}

export function estimatePhysicalCodecCpuCost(
  measuredMs: number | undefined,
  encodedBytes: number,
  cpuUnitCost: number,
): number {
  if (
    (measuredMs !== undefined && (!Number.isFinite(measuredMs) || measuredMs < 0)) ||
    !Number.isSafeInteger(encodedBytes) ||
    encodedBytes < 0 ||
    !Number.isFinite(cpuUnitCost) ||
    cpuUnitCost < 0
  )
    throw new RangeError("Invalid physical codec cost input");
  return (
    (measuredMs !== undefined && measuredMs > 0 ? measuredMs : encodedBytes / 64) * cpuUnitCost
  );
}

export function choosePhysicalDesign(
  policies: readonly IndexPagePolicy[],
  workload: PhysicalWorkload,
  profile: StorageCostProfile,
  objective: OptimizationObjective,
  options: {
    current?: string;
    elapsedMs?: number;
    cooldownMs?: number;
    maintenanceBudgetBytes?: number;
    minimumImprovement?: number;
    writeRequestPriceUsd?: number;
  } = {},
): PhysicalDecision {
  if (
    !policies.length ||
    policies.length > 32 ||
    !Object.values(workload).every((value) => Number.isFinite(value) && value >= 0) ||
    workload.confidence > 1 ||
    workload.cacheHitRate > 1
  )
    throw new Error("Invalid physical design workload");

  const candidates = policies.map((inputPolicy) => {
    const policy = normalizeIndexPagePolicy(inputPolicy),
      identity = sha256(Buffer.from(JSON.stringify(policy)));

    const capacity = Math.max(
      2,
      Math.min(
        policy.maxKeys,
        Math.floor(
          ((policy.leafBytes ?? policy.maxNodeBytes) * (policy.targetOccupancy ?? 0.75)) /
            Math.max(1, workload.entryBytes),
        ),
      ),
    );

    const fanout = Math.max(
      2,
      Math.min(
        policy.maxKeys + 1,
        Math.floor(
          ((policy.internalBytes ?? policy.maxNodeBytes) * (policy.targetOccupancy ?? 0.75)) /
            Math.max(1, (workload.keyBytes ?? workload.entryBytes / 2) + 68),
        ),
      ),
    );

    const leaves = Math.max(1, Math.ceil(workload.entries / capacity));

    const height = 1 + Math.max(0, Math.ceil(Math.log(leaves) / Math.log(fanout)));

    const persistedBytes =
      leaves *
        Math.min(
          policy.leafBytes ?? policy.maxNodeBytes,
          Math.max(256, Math.ceil(capacity * workload.entryBytes)),
        ) +
      Math.ceil((leaves - 1) / (fanout - 1)) *
        Math.min(
          policy.internalBytes ?? policy.maxNodeBytes,
          Math.max(256, Math.ceil(fanout * ((workload.keyBytes ?? workload.entryBytes / 2) + 68))),
        );

    const readRequests =
      (workload.pointReads * height + Math.ceil(workload.rangeRows / capacity)) *
      (1 - workload.cacheHitRate);

    const writeRequests = workload.writes * height,
      leafPageBytes = Math.min(
        policy.leafBytes ?? policy.maxNodeBytes,
        Math.max(256, Math.ceil(capacity * workload.entryBytes)),
      ),
      internalPageBytes = Math.min(
        policy.internalBytes ?? policy.maxNodeBytes,
        Math.max(256, Math.ceil(fanout * ((workload.keyBytes ?? workload.entryBytes / 2) + 68))),
      ),
      pathBytes = Math.max(0, height - 1) * internalPageBytes + leafPageBytes,
      bytes =
        (workload.pointReads * pathBytes + (workload.rangeRows * leafPageBytes) / capacity) *
          (1 - workload.cacheHitRate) +
        workload.writes * pathBytes;

    const cpuWork =
      (workload.pointReads + workload.writes) * height * Math.log2(capacity) + workload.rangeRows;

    const memoryBytes = Math.max(leafPageBytes, internalPageBytes) * height * 2;

    const retentionCostUsd =
      profile.storagePricePerGbMonthUsd === undefined
        ? 0
        : (persistedBytes / 1e9) *
          profile.storagePricePerGbMonthUsd *
          (workload.horizonMonths ?? 1);

    const monetaryCostUsd =
      profile.requestPriceUsd !== undefined &&
      profile.transferPricePerGbUsd !== undefined &&
      options.writeRequestPriceUsd !== undefined
        ? readRequests * profile.requestPriceUsd +
          writeRequests * options.writeRequestPriceUsd +
          (bytes / 1e9) * profile.transferPricePerGbUsd +
          (retentionCostUsd * workload.samples) / Math.max(1, workload.horizonOperations)
        : undefined;

    const relative =
      readRequests * (profile.requestCost + profile.randomReadCost) +
      writeRequests * profile.requestCost +
      bytes * profile.readByteCost +
      cpuWork * profile.cpuUnitCost;

    const score =
      objective === "monetary-cost" && monetaryCostUsd !== undefined
        ? monetaryCostUsd
        : objective === "memory"
          ? relative + memoryBytes / 1024
          : objective === "latency"
            ? relative + height * profile.randomReadCost
            : objective === "throughput"
              ? relative / Math.max(1, profile.effectiveReadConcurrency) +
                writeRequests * profile.requestCost
              : relative;

    return {
      identity,
      policy,
      score,
      readRequests,
      writeRequests,
      bytes,
      cpuWork,
      memoryBytes,
      fanout,
      height,
      persistedBytes,
      ...(profile.storagePricePerGbMonthUsd === undefined ? {} : { retentionCostUsd }),
      ...(monetaryCostUsd === undefined ? {} : { monetaryCostUsd }),
    };
  });

  const ranked = [...candidates].sort(
    (a, b) => a.score - b.score || a.identity.localeCompare(b.identity),
  );

  const reliable = workload.samples >= 32 && workload.confidence >= 0.7;
  const current = candidates.find((candidate) => candidate.identity === options.current);

  let selected = reliable ? ranked[0]! : candidates[0]!;

  let reason = reliable
    ? "minimum modeled physical cost"
    : "conservative policy: insufficient workload evidence";

  let reorganize = false;
  let expectedBenefit = 0;

  if (current && current.identity !== selected.identity) {
    const improvement = current.score - selected.score;
    expectedBenefit = improvement / Math.max(1, current.score);

    const maintenance =
      objective === "monetary-cost" &&
      options.writeRequestPriceUsd !== undefined &&
      profile.requestPriceUsd !== undefined &&
      profile.transferPricePerGbUsd !== undefined
        ? (workload.maintenanceBytes / Math.max(1, current.memoryBytes / 2)) *
            (profile.requestPriceUsd + options.writeRequestPriceUsd) +
          (workload.maintenanceBytes / 1e9) * profile.transferPricePerGbUsd
        : workload.maintenanceBytes * profile.readByteCost +
          (workload.maintenanceBytes / 64) * profile.cpuUnitCost;

    const allowed =
      (options.elapsedMs ?? 0) >= (options.cooldownMs ?? 60000) &&
      workload.maintenanceBytes <= (options.maintenanceBudgetBytes ?? 0) &&
      improvement > current.score * (options.minimumImprovement ?? 0.15) &&
      (improvement * workload.horizonOperations) / Math.max(1, workload.samples) > maintenance;

    if (!allowed) {
      selected = current;
      reason = "retained current policy: hysteresis, cooldown or maintenance budget";
    } else reorganize = true;
  }

  if (objective === "monetary-cost" && selected.monetaryCostUsd === undefined)
    reason += "; currency estimate unavailable without explicit read/write/transfer prices";

  if (objective === "monetary-cost")
    reason +=
      profile.storagePricePerGbMonthUsd === undefined
        ? "; storage-retention price not configured"
        : `; retention estimated over ${workload.horizonMonths ?? 1} months`;

  return Object.freeze({
    policy: policies[candidates.indexOf(selected)]!,
    identity: selected.identity,
    ...(current ? { currentPolicy: current.policy } : {}),
    candidates: Object.freeze(ranked),
    reason,
    confidence: workload.confidence,
    expectedBenefit,
    reorganize,
  });
}
