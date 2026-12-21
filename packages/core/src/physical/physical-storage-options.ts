export type PhysicalStorageOptions =
  | { readonly strategy: "classic" }
  | {
      readonly strategy: "adaptive";
      readonly records?: { readonly policy?: "compact" | "grouped" | "selective" };
      readonly indexes?: AdaptiveIndexOptions;
    };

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
