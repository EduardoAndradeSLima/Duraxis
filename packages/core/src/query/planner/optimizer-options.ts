export type OptimizerStrategy = "rule-based" | "cost-based" | "shadow";
export type OptimizationObjective =
  "balanced" | "latency" | "throughput" | "memory" | "monetary-cost";
/** Named presets that resolve to existing cost-based objectives. */
export type OptimizerProfile = "balanced" | "latency" | "throughput" | "memory" | "storage-cost";

export interface StorageCostProfile {
  readonly readEnvelopeBytes?: number;
  readonly requestCost: number;
  readonly sequentialReadCost: number;
  readonly randomReadCost: number;
  readonly readByteCost: number;
  readonly cpuUnitCost: number;
  readonly effectiveReadConcurrency: number;
  readonly pageBytes: number;
  readonly entriesPerPage: number;
  readonly requestPriceUsd?: number;
  readonly writeRequestPriceUsd?: number;
  readonly storagePricePerGbMonthUsd?: number;
  readonly transferPricePerGbUsd?: number;
  readonly monetaryUnitUsd?: number;
}

export const STORAGE_COST_PROFILES: Readonly<
  Record<"memory" | "disk" | "s3", Readonly<StorageCostProfile>>
> = Object.freeze({
  memory: Object.freeze({
    readEnvelopeBytes: 0,
    requestCost: 0.02,
    sequentialReadCost: 0.01,
    randomReadCost: 0.02,
    readByteCost: 1 / (16 * 1024 * 1024),
    cpuUnitCost: 0.001,
    effectiveReadConcurrency: 1,
    pageBytes: 16384,
    entriesPerPage: 64,
  }),
  disk: Object.freeze({
    readEnvelopeBytes: 512,
    requestCost: 1,
    sequentialReadCost: 0.2,
    randomReadCost: 1,
    readByteCost: 1 / (1024 * 1024),
    cpuUnitCost: 0.001,
    effectiveReadConcurrency: 4,
    pageBytes: 16384,
    entriesPerPage: 64,
  }),
  s3: Object.freeze({
    readEnvelopeBytes: 152,
    requestCost: 10,
    sequentialReadCost: 1,
    randomReadCost: 2,
    readByteCost: 1 / (256 * 1024),
    cpuUnitCost: 0.001,
    effectiveReadConcurrency: 8,
    pageBytes: 16384,
    entriesPerPage: 64,
  }),
});

export interface OptimizerOptions {
  /** Opt-in preset. Existing explicit fields below override its defaults. */
  readonly profile?: OptimizerProfile;
  readonly statistics?: {
    readonly autoAnalyze?: boolean;
    readonly persist?: boolean;
    readonly sampleRecords?: number;
    readonly maxBytes?: number;
    readonly maxRequests?: number;
    readonly maxDurationMs?: number;
    readonly maxWorkingBytes?: number;
    readonly maxAgeMs?: number;
    readonly minRefreshIntervalMs?: number;
    readonly mutationFraction?: number;
  };
  readonly strategy?: OptimizerStrategy;
  readonly objective?: OptimizationObjective;
  readonly storageProfile?: "auto" | "memory" | "disk" | "s3" | StorageCostProfile;
  readonly minimumImprovement?: number;
  readonly materialization?: {
    readonly strategy?: "adaptive" | "full-document";
    readonly maxRanges?: number;
    readonly directoryCacheBytes?: number;
  };
  readonly maxCandidates?: number;
  readonly maxPlanningWork?: number;
  readonly maxPlanningBytes?: number;
  readonly maxStatisticsBytes?: number;
}

export interface ResolvedOptimizerOptions {
  readonly profile?: OptimizerProfile;
  readonly statistics: {
    readonly autoAnalyze: boolean;
    readonly persist: boolean;
    readonly sampleRecords: number;
    readonly maxBytes: number;
    readonly maxRequests: number;
    readonly maxDurationMs: number;
    readonly maxWorkingBytes: number;
    readonly maxAgeMs: number;
    readonly minRefreshIntervalMs: number;
    readonly mutationFraction: number;
  };
  readonly minimumImprovement: number;
  readonly materialization: {
    readonly strategy: "adaptive" | "full-document";
    readonly maxRanges: number;
    readonly directoryCacheBytes: number;
  };
  readonly strategy: OptimizerStrategy;
  readonly objective: OptimizationObjective;
  readonly storageProfile: Readonly<StorageCostProfile>;
  readonly maxCandidates: number;
  readonly maxPlanningWork: number;
  readonly maxPlanningBytes: number;
  readonly maxStatisticsBytes: number;
}

export function resolveOptimizerOptions(
  options: OptimizerOptions = {},
  automatic: "memory" | "disk" | "s3" = "disk",
): ResolvedOptimizerOptions {
  const requestedPolicy: unknown =
    options.materialization && Reflect.get(options.materialization, "strategy");

  if (requestedPolicy === "strict")
    throw new TypeError("Strict physical materialization policies are unsupported");

  const minimumImprovement = options.minimumImprovement ?? 0.1;

  const materialization = Object.freeze({
    strategy: options.materialization?.strategy ?? "adaptive",
    maxRanges: options.materialization?.maxRanges ?? 8,
    directoryCacheBytes: options.materialization?.directoryCacheBytes ?? 1024 * 1024,
  });

  if (
    !Number.isFinite(minimumImprovement) ||
    minimumImprovement < 0 ||
    minimumImprovement >= 1 ||
    !["adaptive", "full-document"].includes(materialization.strategy) ||
    !Number.isSafeInteger(materialization.maxRanges) ||
    materialization.maxRanges < 1 ||
    materialization.maxRanges > 64 ||
    !Number.isSafeInteger(materialization.directoryCacheBytes) ||
    materialization.directoryCacheBytes < 0
  )
    throw new RangeError("Invalid optimizer materialization or improvement policy");

  if (
    options.profile !== undefined &&
    !["balanced", "latency", "throughput", "memory", "storage-cost"].includes(options.profile)
  )
    throw new TypeError("Invalid optimizer profile");

  const profileObjective: OptimizationObjective | undefined =
      options.profile === "storage-cost" ? "monetary-cost" : options.profile,
    strategy = options.strategy ?? (options.profile ? "cost-based" : "rule-based");

  const statistics = Object.freeze({
    autoAnalyze: options.statistics?.autoAnalyze ?? strategy !== "rule-based",
    persist: options.statistics?.persist ?? strategy !== "rule-based",
    sampleRecords: options.statistics?.sampleRecords ?? 64,
    maxBytes: options.statistics?.maxBytes ?? 8 * 1024 * 1024,
    maxRequests: options.statistics?.maxRequests ?? 128,
    maxDurationMs: options.statistics?.maxDurationMs ?? 250,
    maxWorkingBytes: options.statistics?.maxWorkingBytes ?? 8 * 1024 * 1024,
    maxAgeMs: options.statistics?.maxAgeMs ?? 300000,
    minRefreshIntervalMs: options.statistics?.minRefreshIntervalMs ?? 60000,
    mutationFraction: options.statistics?.mutationFraction ?? 0.2,
  });

  if (
    typeof statistics.autoAnalyze !== "boolean" ||
    typeof statistics.persist !== "boolean" ||
    ![
      statistics.sampleRecords,
      statistics.maxBytes,
      statistics.maxRequests,
      statistics.maxDurationMs,
      statistics.maxWorkingBytes,
      statistics.maxAgeMs,
      statistics.minRefreshIntervalMs,
    ].every((v) => Number.isSafeInteger(v) && v > 0) ||
    statistics.sampleRecords > 10000 ||
    !Number.isFinite(statistics.mutationFraction) ||
    statistics.mutationFraction <= 0 ||
    statistics.mutationFraction > 1
  )
    throw new RangeError("Invalid optimizer statistics lifecycle configuration");

  const objective = options.objective ?? profileObjective ?? "balanced";

  if (
    !["rule-based", "cost-based", "shadow"].includes(strategy) ||
    !["balanced", "latency", "throughput", "memory", "monetary-cost"].includes(objective)
  )
    throw new TypeError("Invalid optimizer strategy or objective");

  const requested =
    options.storageProfile === undefined || options.storageProfile === "auto"
      ? automatic
      : options.storageProfile;

  const profile = typeof requested === "string" ? STORAGE_COST_PROFILES[requested] : requested;

  if (
    !profile ||
    !["requestCost", "sequentialReadCost", "randomReadCost", "readByteCost", "cpuUnitCost"].every(
      (key) => {
        const value = Reflect.get(profile, key);
        return typeof value === "number" && Number.isFinite(value) && value >= 0;
      },
    ) ||
    ![profile.effectiveReadConcurrency, profile.pageBytes, profile.entriesPerPage].every(
      (v) => Number.isSafeInteger(v) && v >= 1,
    ) ||
    [
      profile.requestPriceUsd,
      profile.writeRequestPriceUsd,
      profile.storagePricePerGbMonthUsd,
      profile.transferPricePerGbUsd,
      profile.monetaryUnitUsd,
      profile.readEnvelopeBytes,
    ].some((v) => v !== undefined && (!Number.isFinite(v) || v < 0))
  )
    throw new TypeError("Invalid optimizer storage cost profile");

  if (
    objective === "monetary-cost" &&
    (profile.requestPriceUsd === undefined ||
      profile.transferPricePerGbUsd === undefined ||
      !profile.monetaryUnitUsd)
  )
    throw new TypeError(
      "Monetary optimization requires configured request/transfer prices and a positive monetaryUnitUsd",
    );

  const limits = {
    maxCandidates: options.maxCandidates ?? 32,
    maxPlanningWork: options.maxPlanningWork ?? 16384,
    maxPlanningBytes: options.maxPlanningBytes ?? 1024 * 1024,
    maxStatisticsBytes: options.maxStatisticsBytes ?? 1024 * 1024,
  };

  if (
    !Object.values(limits).every((v) => Number.isSafeInteger(v) && v > 0) ||
    limits.maxCandidates > 1024
  )
    throw new RangeError("Invalid optimizer budgets");

  return Object.freeze({
    ...(options.profile ? { profile: options.profile } : {}),
    statistics,
    minimumImprovement,
    materialization,
    strategy,
    objective,
    storageProfile: Object.freeze({ ...profile }),
    ...limits,
  });
}
