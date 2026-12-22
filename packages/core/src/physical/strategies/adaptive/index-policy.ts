import type { IndexPagePolicy } from "../../contracts/index-storage-strategy.js";

/** Validates and completes a semantic page policy without serializing it. */
export function normalizeIndexPagePolicy(policy: IndexPagePolicy): IndexPagePolicy {
  const maxKeys = policy.maxKeys,
    maxNodeBytes = policy.maxNodeBytes,
    leafBytes = policy.leafBytes ?? maxNodeBytes,
    internalBytes = policy.internalBytes ?? maxNodeBytes,
    targetOccupancy = policy.targetOccupancy ?? 0.75;
  if (
    ![maxKeys, maxNodeBytes, leafBytes, internalBytes].every(Number.isSafeInteger) ||
    maxKeys < 3 ||
    maxKeys > 4096 ||
    Math.min(maxNodeBytes, leafBytes, internalBytes) < 256 ||
    Math.max(maxNodeBytes, leafBytes, internalBytes) > 1024 * 1024 ||
    leafBytes > maxNodeBytes ||
    internalBytes > maxNodeBytes ||
    !Number.isFinite(targetOccupancy) ||
    targetOccupancy < 0.5 ||
    targetOccupancy > 0.95 ||
    !Number.isInteger(targetOccupancy * 10000)
  )
    throw new Error("Invalid APSE page policy");
  return Object.freeze({
    maxKeys,
    maxNodeBytes,
    leafBytes,
    internalBytes,
    targetOccupancy: Math.round(targetOccupancy * 10000) / 10000,
  });
}
