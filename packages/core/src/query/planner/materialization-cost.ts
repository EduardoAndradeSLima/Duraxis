import type { StorageCostProfile, OptimizationObjective } from "./optimizer-options.js";

export interface MaterializationCost {
  readonly strategy: "full-document" | "projected-record";
  readonly storageRequests: number;
  readonly physicalBytesRead: number;
  readonly cpuWork: number;
  readonly peakMemoryBytes: number;
  readonly totalCost: number;
  readonly monetaryCostUsd?: number;
}

export function materializationCost(
  strategy: MaterializationCost["strategy"],
  requests: number,
  bytes: number,
  profile: StorageCostProfile,
  objective: OptimizationObjective,
  cached = false,
): MaterializationCost {
  const storageRequests = cached ? 0 : requests;
  const physicalBytesRead = cached ? 0 : bytes + requests * (profile.readEnvelopeBytes ?? 0);

  const cpuWork = bytes / 64;

  const monetary =
    profile.requestPriceUsd !== undefined && profile.transferPricePerGbUsd !== undefined
      ? storageRequests * profile.requestPriceUsd +
        (physicalBytesRead / 1e9) * profile.transferPricePerGbUsd
      : undefined;

  const transfer = physicalBytesRead * profile.readByteCost;

  const io = storageRequests * (profile.requestCost + profile.randomReadCost) + transfer;
  const cpu = cpuWork * profile.cpuUnitCost;

  const peakMemoryBytes = bytes * 3;

  const totalCost =
    objective === "monetary-cost"
      ? monetary! / profile.monetaryUnitUsd!
      : objective === "memory"
        ? io + cpu + peakMemoryBytes / 1024
        : io + cpu;

  return Object.freeze({
    strategy,
    storageRequests,
    physicalBytesRead,
    cpuWork,
    peakMemoryBytes,
    totalCost,
    ...(monetary !== undefined ? { monetaryCostUsd: monetary } : {}),
  });
}
