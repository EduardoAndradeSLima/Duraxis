import type { StorageDriver } from "@duraxis/storage";
import type { PhysicalCodec } from "./contracts/physical-codec.js";
import type { PhysicalStorageOptions } from "./physical-storage-options.js";
import type { OptimizerProfile } from "../query/planner/optimizer-options.js";

export type PhysicalEngineName = "cpse" | "apse";
export type PhysicalDriverName = "memory" | "disk" | "s3" | "custom";
export type ConfigurationMaturity = "stable" | "experimental" | "unsupported";
export type BuiltInCodecName = "json" | "segmented" | "binary";

export interface PhysicalCompositionCatalogEntry {
  readonly engine: PhysicalEngineName;
  readonly codec: BuiltInCodecName;
  readonly driver: Exclude<PhysicalDriverName, "custom">;
  readonly maturity: ConfigurationMaturity;
  readonly reason: string;
  readonly recordPolicies: readonly string[];
  readonly indexPolicies: readonly string[];
  readonly maintenanceModes: readonly ("manual" | "automatic")[];
  /** Status is assigned per exact policy combination; maintenance mode is independent of fixed-policy stability. */
  readonly policyProfiles: readonly PhysicalPolicyProfile[];
}

export interface PhysicalPolicyProfile {
  readonly records: string;
  readonly indexes: string;
  readonly maintenance: "manual" | "automatic";
  readonly status: ConfigurationMaturity;
  readonly reason: string;
}

function policyProfiles(
  engine: PhysicalEngineName,
  recordPolicies: readonly string[],
  indexPolicies: readonly string[],
  maintenanceModes: readonly ("manual" | "automatic")[],
  fixedStatus: ConfigurationMaturity = engine === "apse" ? "stable" : "experimental",
): readonly PhysicalPolicyProfile[] {
  return recordPolicies.flatMap((records) =>
    indexPolicies.flatMap((indexes) =>
      maintenanceModes.map((maintenance) => ({
        records,
        indexes,
        maintenance,
        status:
          maintenance === "automatic"
            ? ("experimental" as const)
            : engine === "apse" || maintenance === "manual"
              ? fixedStatus
              : ("unsupported" as const),
        reason:
          engine === "apse" && maintenance === "automatic"
            ? "APSE automatic maintenance has not passed its independent controller qualification."
            : engine === "apse"
              ? "Supported fixed/manual APSE composition; existing functional, persistence and driver contracts apply."
              : "CPSE has no APSE maintenance policy.",
      })),
    ),
  );
}

const drivers = ["memory", "disk", "s3"] as const;
const codecNames = ["json", "segmented", "binary"] as const;

/** Built-in composition maturity source of truth. Stable status follows functional and persistence contracts. */
const cpseEntries: PhysicalCompositionCatalogEntry[] = codecNames.flatMap((codec) =>
    drivers.map((driver) => ({
      engine: "cpse" as const,
      codec,
      driver,
      maturity: codec === "json" ? ("stable" as const) : ("experimental" as const),
      reason:
        codec === "json"
          ? "Stable CPSE JSON composition; the default engine, codec and persisted bytes are preserved."
          : `${codec} is supported by conformance tests but has narrower persisted-format compatibility than CPSE JSON.`,
      recordPolicies: ["codec-default"],
      indexPolicies: ["classic"],
      maintenanceModes: ["manual"] as const,
      policyProfiles: policyProfiles(
        "cpse",
        ["codec-default"],
        ["classic"],
        ["manual"],
        codec === "json" ? "stable" : "experimental",
      ),
    })),
  ),
  apseEntries: PhysicalCompositionCatalogEntry[] = codecNames.flatMap((codec) =>
    drivers.map((driver) => ({
      engine: "apse" as const,
      codec,
      driver,
      maturity: "stable" as const,
      reason:
        "Supported built-in APSE fixed/manual composition; functional, persistence and official-driver contracts are covered by repository conformance tests. Automatic maintenance is independently experimental.",
      recordPolicies: ["compact", "grouped", "selective"],
      indexPolicies: ["fixed", "adaptive"],
      maintenanceModes: ["manual", "automatic"] as const,
      policyProfiles: policyProfiles(
        "apse",
        ["compact", "grouped", "selective"],
        ["fixed", "adaptive"],
        ["manual", "automatic"],
      ),
    })),
  );

export const PHYSICAL_COMPOSITION_CATALOG: readonly PhysicalCompositionCatalogEntry[] =
  Object.freeze(
    [...cpseEntries, ...apseEntries].map((entry) =>
      Object.freeze({
        ...entry,
        recordPolicies: Object.freeze([...entry.recordPolicies]),
        indexPolicies: Object.freeze([...entry.indexPolicies]),
        maintenanceModes: Object.freeze([...entry.maintenanceModes]),
        policyProfiles: Object.freeze(
          entry.policyProfiles.map((profile) => Object.freeze({ ...profile })),
        ),
      }),
    ),
  );

export interface PhysicalCompositionMaturityInput {
  readonly engine: PhysicalEngineName;
  readonly codecName: string;
  readonly driverName: PhysicalDriverName;
  /** Omitted or custom provenance never qualifies for a built-in catalog row. */
  readonly codecProvenance?: BuiltInCodecName | "custom";
  readonly driverProvenance?: Exclude<PhysicalDriverName, "custom"> | "custom";
  readonly recordPolicy: string;
  readonly indexPolicy: string;
  readonly maintenanceMode: "manual" | "automatic";
}

export interface PhysicalCompositionMaturity {
  readonly status: ConfigurationMaturity;
  readonly reason: string;
  readonly fixedPolicyStatus: ConfigurationMaturity;
  readonly automaticMaintenanceStatus: ConfigurationMaturity;
}

export function physicalCompositionMaturity(
  input: PhysicalCompositionMaturityInput,
): PhysicalCompositionMaturity {
  const entry =
    input.codecProvenance === input.codecName &&
    input.driverProvenance === input.driverName &&
    input.codecProvenance !== "custom" &&
    input.driverProvenance !== "custom"
      ? PHYSICAL_COMPOSITION_CATALOG.find(
          (candidate) =>
            candidate.engine === input.engine &&
            candidate.codec === input.codecName &&
            candidate.driver === input.driverName,
        )
      : undefined;
  if (!entry)
    return Object.freeze({
      status: "experimental",
      reason:
        input.codecProvenance === "custom" || input.codecProvenance === undefined
          ? "This codec's built-in provenance was not established; the composition is experimental."
          : input.driverProvenance === "custom" || input.driverProvenance === undefined
            ? "This driver's built-in provenance was not established; the composition is experimental."
            : "This built-in codec and driver composition has not been independently qualified.",
      fixedPolicyStatus: "experimental",
      automaticMaintenanceStatus: "experimental",
    });
  const compatibleProfiles = entry.policyProfiles.filter(
    (profile) =>
      profile.records === input.recordPolicy &&
      profile.indexes === input.indexPolicy &&
      profile.maintenance === input.maintenanceMode,
  );
  const policyProfile = compatibleProfiles[0];
  if (!policyProfile)
    return Object.freeze({
      status: "unsupported",
      reason: "The selected physical policy is not supported by this engine composition.",
      fixedPolicyStatus: "unsupported",
      automaticMaintenanceStatus: "unsupported",
    });
  if (input.engine === "apse") {
    const fixedProfile = entry.policyProfiles.find(
      (profile) =>
        profile.records === input.recordPolicy &&
        profile.indexes === input.indexPolicy &&
        profile.maintenance === "manual",
    );
    return Object.freeze({
      status:
        input.maintenanceMode === "automatic"
          ? policyProfile.status
          : (fixedProfile?.status ?? "unsupported"),
      reason: policyProfile.reason,
      fixedPolicyStatus: fixedProfile?.status ?? "unsupported",
      automaticMaintenanceStatus: "experimental",
    });
  }
  return Object.freeze({
    status: entry.maturity,
    reason: entry.reason,
    fixedPolicyStatus: entry.maturity,
    automaticMaintenanceStatus: "unsupported",
  });
}

export interface EffectivePhysicalConfiguration {
  readonly engine: PhysicalEngineName;
  readonly codec: {
    readonly id: string;
    readonly formatIdentity: string;
    readonly builtIn: boolean;
  };
  readonly driver: {
    readonly kind: PhysicalDriverName;
    readonly boundedReads: boolean;
    readonly authenticatedRanges: boolean;
    readonly rangeReadMode: "available" | "complete-record-fallback";
    readonly singleRuntime: boolean;
    readonly costProfile: "memory" | "disk" | "s3" | "custom";
  };
  readonly policies: {
    readonly records: string;
    readonly indexes: string;
    readonly indexPages: {
      readonly minBytes: number;
      readonly targetBytes: number;
      readonly maxBytes: number;
      readonly leafBytes: number;
      readonly internalBytes: number;
      readonly overrides: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    } | null;
    readonly maintenance: "manual" | "automatic";
  };
  readonly optimizer: {
    readonly profile: OptimizerProfile | null;
    readonly strategy: string;
    readonly objective: string;
    readonly storageProfile: string;
  };
  readonly maturity: PhysicalCompositionMaturity;
  readonly resolution: readonly string[];
}

export function describePhysicalConfiguration(
  codec: PhysicalCodec,
  storage: StorageDriver,
  physicalStorage: PhysicalStorageOptions | undefined,
  selection: {
    readonly codecSource: string;
    readonly codecProvenance: BuiltInCodecName | "custom";
    readonly driverProvenance: PhysicalDriverName;
  },
  optimizer: {
    readonly profile?: OptimizerProfile;
    readonly strategy: string;
    readonly objective: string;
    readonly storageProfileName: string;
    readonly storageProfileFallback: boolean;
  },
): EffectivePhysicalConfiguration {
  const engine: PhysicalEngineName = physicalStorage?.strategy === "adaptive" ? "apse" : "cpse",
    codecName = selection.codecProvenance === "custom" ? undefined : selection.codecProvenance,
    capabilities = storage.capabilities,
    driverKind = selection.driverProvenance,
    records =
      engine === "cpse"
        ? "codec-default"
        : ((physicalStorage as Extract<PhysicalStorageOptions, { strategy: "adaptive" }>).records
            ?.policy ?? "compact"),
    indexes =
      engine === "cpse"
        ? "classic"
        : ((physicalStorage as Extract<PhysicalStorageOptions, { strategy: "adaptive" }>).indexes
            ?.policy ?? "fixed"),
    indexOptions =
      engine === "apse"
        ? (physicalStorage as Extract<PhysicalStorageOptions, { strategy: "adaptive" }>).indexes
        : undefined,
    pageMin = indexOptions?.pageBytes?.min ?? 4096,
    pageMax = indexOptions?.pageBytes?.max ?? 262144,
    pageTarget = indexOptions?.pageBytes?.target ?? Math.min(pageMax, Math.max(pageMin, 16384)),
    maintenance =
      engine === "apse"
        ? ((physicalStorage as Extract<PhysicalStorageOptions, { strategy: "adaptive" }>)
            .maintenance?.mode ?? "manual")
        : "manual",
    maturity = physicalCompositionMaturity({
      engine,
      codecName: codecName ?? codec.formatIdentity,
      driverName: driverKind,
      codecProvenance: selection.codecProvenance,
      driverProvenance: selection.driverProvenance,
      recordPolicy: records,
      indexPolicy: indexes,
      maintenanceMode: maintenance,
    });
  return Object.freeze({
    engine,
    codec: Object.freeze({
      id: codec.id,
      formatIdentity: codec.formatIdentity,
      builtIn: selection.codecProvenance !== "custom",
    }),
    driver: Object.freeze({
      kind: driverKind,
      boundedReads: capabilities?.boundedReads === true,
      authenticatedRanges: capabilities?.authenticatedRanges === true,
      rangeReadMode:
        storage.getRange && capabilities?.authenticatedRanges === true
          ? "available"
          : "complete-record-fallback",
      singleRuntime: capabilities?.singleRuntime === true,
      costProfile: capabilities?.costProfile ?? "custom",
    }),
    policies: Object.freeze({
      records,
      indexes,
      indexPages:
        engine === "apse"
          ? Object.freeze({
              minBytes: pageMin,
              targetBytes: pageTarget,
              maxBytes: pageMax,
              leafBytes: indexOptions?.leafBytes ?? pageTarget,
              internalBytes: indexOptions?.internalBytes ?? pageTarget,
              overrides: Object.freeze({ ...(indexOptions?.overrides ?? {}) }),
            })
          : null,
      maintenance,
    }),
    optimizer: Object.freeze({
      profile: optimizer.profile ?? null,
      strategy: optimizer.strategy,
      objective: optimizer.objective,
      storageProfile: optimizer.storageProfileName,
    }),
    maturity,
    resolution: Object.freeze([
      physicalStorage === undefined
        ? "No engine was configured; CPSE was selected."
        : engine === "apse"
          ? "The explicitly selected APSE engine is active."
          : "The explicitly selected CPSE engine is active.",
      selection.codecSource,
      codecName === undefined
        ? "The codec was not selected by a built-in factory name; it is custom and experimental."
        : `Built-in ${codecName} codec was selected by its registered factory name.`,
      selection.driverProvenance === "custom"
        ? "The driver has no trusted built-in provenance; it is custom and experimental."
        : `The official ${selection.driverProvenance} driver integration established its provenance.`,
      capabilities?.boundedReads === true
        ? "The storage driver satisfies Core's bounded-read requirement."
        : "The storage driver does not satisfy Core's bounded-read requirement.",
      storage.getRange && capabilities?.authenticatedRanges === true
        ? "Authenticated range reads are available when a codec and record representation support them."
        : "Authenticated range reads are unavailable; selective projections use complete-record reads when the codec permits that fallback.",
      optimizer.storageProfileFallback
        ? "The driver has no optimizer cost profile; Core's existing disk-profile fallback is active."
        : `The ${optimizer.storageProfileName} optimizer storage profile is active.`,
      optimizer.profile
        ? `The ${optimizer.profile} optimizer profile resolves to strategy=${optimizer.strategy} and objective=${optimizer.objective}; explicit optimizer fields override profile defaults.`
        : `The existing optimizer configuration resolves to strategy=${optimizer.strategy} and objective=${optimizer.objective}.`,
    ]),
  });
}

export function isBuiltInCodecName(value: string): value is BuiltInCodecName {
  return (codecNames as readonly string[]).includes(value);
}
