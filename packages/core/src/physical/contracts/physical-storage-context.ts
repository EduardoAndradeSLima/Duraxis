import type { PhysicalStorageStrategy } from "./physical-storage-strategy.js";

export interface PhysicalStorageContext {
  readonly namespace: string;
  readonly manifestKey: string;
  readonly statisticsKey: string;
  readonly objectPrefix: string;
  readonly commitPrefix: string;
  readonly indexNodePrefix: string;
  readonly physical: PhysicalStorageStrategy;
  validateLogicalKey(key: string): void;
  validateIndexEntryKey(key: string): void;
}
