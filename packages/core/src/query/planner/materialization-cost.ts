import type { StorageCostProfile, OptimizationObjective } from "./optimizer-options.js";

export interface MaterializationCost {
  readonly strategy: "full-document" | "projected-record";
  readonly storageRequests: number;
  readonly physicalBytesRead: number;
  readonly cpuWork: number;
  readonly peakMemoryBytes: number;
  readonly totalCost: number;
  readonly monetaryCostUsd?: number;
  readonly decodedBytes?: number;
  readonly authenticatedBytes?: number;
  readonly metadataBytes?: number;
  readonly authenticationRanges?: number;
}

export function materializationCost(
  strategy: MaterializationCost["strategy"],
  requests: number,
  bytes: number,
  profile: StorageCostProfile,
  objective: OptimizationObjective,
  cached = false,
  details?: {
    readonly decodedBytes?: number;
    readonly authenticatedBytes?: number;
    readonly metadataBytes?: number;
    readonly authenticationRanges?: number;
  },
): MaterializationCost {
  if (
    details &&
    Object.values(details).some(
      (value) => value !== undefined && (!Number.isFinite(value) || value < 0),
    )
  )
    throw new RangeError("Invalid materialization work estimate");

  const storageRequests = cached ? 0 : requests;
  const physicalBytesRead = cached ? 0 : bytes + requests * (profile.readEnvelopeBytes ?? 0);

  const decodedBytes = details?.decodedBytes ?? bytes,
    authenticatedBytes = details?.authenticatedBytes ?? 0,
    metadataBytes = details?.metadataBytes ?? 0,
    authenticationRanges = details?.authenticationRanges ?? 0;

  const cpuWork =
    decodedBytes / 64 + authenticatedBytes / 64 + metadataBytes / 32 + authenticationRanges * 2;

  const monetary =
    profile.requestPriceUsd !== undefined && profile.transferPricePerGbUsd !== undefined
      ? storageRequests * profile.requestPriceUsd +
        (physicalBytesRead / 1e9) * profile.transferPricePerGbUsd
      : undefined;

  const transfer = physicalBytesRead * profile.readByteCost;

  const io = storageRequests * (profile.requestCost + profile.randomReadCost) + transfer;
  const cpu = cpuWork * profile.cpuUnitCost;

  const peakMemoryBytes = bytes + decodedBytes * 2 + metadataBytes * 4;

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
    ...(details ? { decodedBytes, authenticatedBytes, metadataBytes, authenticationRanges } : {}),
    ...(monetary !== undefined ? { monetaryCostUsd: monetary } : {}),
  });
}
