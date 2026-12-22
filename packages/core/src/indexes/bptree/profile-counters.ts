export interface BPlusTreeProfileCounters {
  sha256Calls: number;
  sha256InputBytes: number;
  binaryWriterAllocations: number;
  binaryWriterAllocatedBytes: number;
  bufferAllocations: number;
  bufferAllocatedBytes: number;
  byteCopyCalls: number;
  copiedBytes: number;
  stringConversions: number;
  stringConversionBytes: number;
  hexEncodes: number;
  hexDecodes: number;
  base64Encodes: number;
  base64Decodes: number;
  nodeValidations: number;
  validatedKeys: number;
  validatedValues: number;
  pageMeasures: number;
  pageEncodes: number;
  pageDecodes: number;
  stagedNodes: number;
  persistedStagedNodes: number;
  discardedStagedNodes: number;
}

const ZERO: BPlusTreeProfileCounters = {
  sha256Calls: 0,
  sha256InputBytes: 0,
  binaryWriterAllocations: 0,
  binaryWriterAllocatedBytes: 0,
  bufferAllocations: 0,
  bufferAllocatedBytes: 0,
  byteCopyCalls: 0,
  copiedBytes: 0,
  stringConversions: 0,
  stringConversionBytes: 0,
  hexEncodes: 0,
  hexDecodes: 0,
  base64Encodes: 0,
  base64Decodes: 0,
  nodeValidations: 0,
  validatedKeys: 0,
  validatedValues: 0,
  pageMeasures: 0,
  pageEncodes: 0,
  pageDecodes: 0,
  stagedNodes: 0,
  persistedStagedNodes: 0,
  discardedStagedNodes: 0,
};

const PROFILE_SYMBOL = Symbol.for("duraxis.apse.profile-counters");
const profileHost = globalThis as unknown as {
  [key: symbol]: BPlusTreeProfileCounters | undefined;
};
let counters: BPlusTreeProfileCounters | undefined =
  process.env.APSE_PROFILE_DIAGNOSTICS === "1" ? { ...ZERO } : undefined;

if (counters) profileHost[PROFILE_SYMBOL] = counters;

export function enableBPlusTreeProfiling(enabled: boolean): void {
  counters = enabled ? { ...ZERO } : undefined;
  profileHost[PROFILE_SYMBOL] = counters;
}

export function resetBPlusTreeProfileCounters(): void {
  if (counters) {
    counters = { ...ZERO };
    profileHost[PROFILE_SYMBOL] = counters;
  }
}

export function addBPlusTreeProfileCount(key: keyof BPlusTreeProfileCounters, amount = 1): void {
  if (counters) counters[key] += amount;
}

export function getBPlusTreeProfileCounters(): Readonly<BPlusTreeProfileCounters> | undefined {
  return counters ? { ...counters } : undefined;
}
