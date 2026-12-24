export type PhysicalStorageOptions =
  | { readonly strategy: "classic" }
  | {
      readonly strategy: "adaptive";
      readonly records?: { readonly policy?: "compact" | "grouped" | "selective" };
      readonly indexes?: AdaptiveIndexOptions;
      readonly maintenance?: AdaptivePhysicalMaintenanceOptions;
    };

export interface AdaptivePhysicalMaintenanceOptions {
  readonly mode: "manual" | "automatic";
  /** Collect workload observations for controller decisions. Defaults to true. */
  readonly observeWorkload?: boolean;
  /** Minimum operations observed before a policy can be changed. */
  readonly minimumSamples?: number;
  /** Minimum delay between bounded background batches. */
  readonly minIntervalMs?: number;
  readonly maxBatchRecords?: number;
  readonly maxBatchEntries?: number;
  readonly maxBatchBytes?: number;
  /** Accounted batch working set; must be at least four times maxBatchBytes. */
  readonly maxWorkingBytes?: number;
  readonly horizonOperations?: number;
  /** Predicted future reads per record for APSE record-layout amortization. 0 disables automatic record rewrites. */
  readonly expectedRecordReadsPerRecord?: number;
  readonly horizonMonths?: number;
}

export interface AdaptiveIndexOptions {
  readonly policy?: "fixed" | "adaptive";
  readonly pageBytes?: { readonly min?: number; readonly max?: number; readonly target?: number };
  readonly maxEntries?: number;
  readonly leafBytes?: number;
  readonly internalBytes?: number;
  readonly targetOccupancy?: number;
  readonly maintenance?: { readonly mode: "manual" };
  readonly overrides?: Readonly<Record<string, Omit<AdaptiveIndexOptions, "overrides">>>;
}
