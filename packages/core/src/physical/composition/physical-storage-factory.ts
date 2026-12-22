import type { DuraxisDatabaseOptions } from "../../database/duraxis-database.js";
import type { PhysicalStorageContext } from "../contracts/physical-storage-context.js";
import { createClassicEngine } from "../strategies/classic/classic-engine.js";
import { createAdaptiveEngine } from "../strategies/adaptive/adaptive-engine.js";
import type { ResourceScope } from "../../resources/resource-manager.js";
import type { PhysicalCodec } from "../contracts/physical-codec.js";
import type { PhysicalCodecSelection } from "./physical-codec-selection.js";
import { JSONCodec } from "../codecs/json/json-codec.js";
import { SegmentedCodec } from "../codecs/segmented/segmented-codec.js";
import { BinaryCodec } from "../codecs/binary/binary-codec.js";
import { validateRecordCapabilities } from "../shared/codec-runtime-validation.js";

type PhysicalStorageFactoryOptions = Pick<
  DuraxisDatabaseOptions,
  "namespace" | "recordFormat" | "physicalStorage" | "optimizer" | "physicalCodec"
> &
  Partial<Pick<DuraxisDatabaseOptions, "storage">>;

const builtInCodecs = { json: JSONCodec, segmented: SegmentedCodec, binary: BinaryCodec } as const;
const codecProvenance = new WeakMap<
  PhysicalStorageContext,
  keyof typeof builtInCodecs | "custom"
>();
const metadataFamilies = [
  "outcomes",
  "commits",
  "sequences",
  "idempotency",
  "locks",
  "leases",
  "migrations",
  "indexPolicies",
  "statistics",
  "manifests",
  "controlHeads",
] as const;

export function createPhysicalStorage(
  options: PhysicalStorageFactoryOptions,
  resourcesOrCodec?: ResourceScope | PhysicalCodecSelection,
  codecClass?: PhysicalCodecSelection,
): PhysicalStorageContext {
  const resources = typeof resourcesOrCodec === "object" ? resourcesOrCodec : undefined,
    explicitArgument = typeof resourcesOrCodec === "object" ? undefined : resourcesOrCodec,
    explicitSelection = explicitArgument ?? codecClass ?? options.physicalCodec;

  if (explicitSelection !== undefined && options.recordFormat !== undefined)
    throw new TypeError("physicalCodec and recordFormat cannot be configured together");

  const selected =
    explicitSelection ??
    (options.recordFormat === "segmented"
      ? "segmented"
      : options.recordFormat === "json"
        ? "json"
        : options.physicalStorage?.strategy === "adaptive"
          ? "binary"
          : "json");
  const Codec =
    typeof selected === "string"
      ? Object.hasOwn(builtInCodecs, selected)
        ? builtInCodecs[selected as keyof typeof builtInCodecs]
        : undefined
      : selected;
  if (typeof Codec !== "function")
    throw new TypeError(
      `Unsupported physical codec ${String(selected)}; choose json, segmented, binary, or a codec constructor`,
    );
  const codec: PhysicalCodec = new Codec();
  validateCodec(codec);
  const selectedCodecProvenance =
    typeof selected === "string" && Object.hasOwn(builtInCodecs, selected)
      ? (selected as keyof typeof builtInCodecs)
      : "custom";

  const withProvenance = (context: PhysicalStorageContext): PhysicalStorageContext => {
    codecProvenance.set(context, selectedCodecProvenance);
    return context;
  };

  if (options.physicalStorage?.strategy === "adaptive") {
    if (options.recordFormat !== undefined)
      throw new TypeError("APSE cannot use classic recordFormat");

    if (!options.storage) throw new Error("APSE requires an explicit storage context");

    return withProvenance(
      createAdaptiveEngine(
        { ...options, storage: options.storage, physicalStorage: options.physicalStorage },
        codec,
        resources,
      ),
    );
  }

  if (options.physicalStorage && options.physicalStorage.strategy !== "classic")
    throw new TypeError("Invalid physical storage strategy");

  return withProvenance(
    createClassicEngine(
      { namespace: options.namespace, storage: options.storage, resources },
      codec,
    ),
  );
}

/** Internal factory provenance; codec identity strings do not establish built-in status. */
export function physicalCodecProvenance(
  context: PhysicalStorageContext,
): keyof typeof builtInCodecs | "custom" {
  return codecProvenance.get(context) ?? "custom";
}

function validateCodec(codec: PhysicalCodec): void {
  if (
    !codec ||
    typeof codec !== "object" ||
    typeof codec.id !== "string" ||
    !codec.id.trim() ||
    typeof codec.formatIdentity !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(codec.formatIdentity) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(codec.id) ||
    !codec.records ||
    !codec.pages ||
    !codec.metadata ||
    !codec.references ||
    typeof codec.records.resourceBounds !== "function" ||
    typeof codec.records.encode !== "function" ||
    typeof codec.records.decode !== "function" ||
    typeof codec.records.validate !== "function" ||
    typeof codec.records.decodeFields !== "function" ||
    typeof codec.records.encodeDetailed !== "function" ||
    typeof codec.records.planStorageRead !== "function" ||
    typeof codec.records.verifyReference !== "function" ||
    typeof codec.records.capabilities !== "function" ||
    typeof codec.pages.encode !== "function" ||
    typeof codec.pages.decode !== "function" ||
    !Number.isSafeInteger(codec.pages.maxBytes) ||
    codec.pages.maxBytes < 1 ||
    !Number.isSafeInteger(codec.metadata.maxBytes) ||
    codec.metadata.maxBytes < 1 ||
    !codec.metadata.outcomes ||
    typeof codec.metadata.outcomes.encode !== "function" ||
    typeof codec.metadata.outcomes.decode !== "function" ||
    !codec.metadata.commits ||
    typeof codec.metadata.commits.encode !== "function" ||
    typeof codec.metadata.commits.decode !== "function" ||
    !codec.metadata.sequences ||
    typeof codec.metadata.sequences.encode !== "function" ||
    typeof codec.metadata.sequences.decode !== "function" ||
    !codec.metadata.idempotency ||
    typeof codec.metadata.idempotency.encode !== "function" ||
    typeof codec.metadata.idempotency.decode !== "function" ||
    !codec.metadata.locks ||
    typeof codec.metadata.locks.encode !== "function" ||
    typeof codec.metadata.locks.decode !== "function" ||
    !codec.metadata.leases ||
    typeof codec.metadata.leases.encode !== "function" ||
    typeof codec.metadata.leases.decode !== "function" ||
    !codec.metadata.migrations ||
    typeof codec.metadata.migrations.encode !== "function" ||
    typeof codec.metadata.migrations.decode !== "function" ||
    !codec.metadata.indexPolicies ||
    typeof codec.metadata.indexPolicies.encode !== "function" ||
    typeof codec.metadata.indexPolicies.decode !== "function" ||
    !codec.metadata.statistics ||
    typeof codec.metadata.statistics.encode !== "function" ||
    typeof codec.metadata.statistics.decode !== "function" ||
    !codec.metadata.manifests ||
    typeof codec.metadata.manifests.encode !== "function" ||
    typeof codec.metadata.manifests.decode !== "function" ||
    !codec.metadata.controlHeads ||
    typeof codec.metadata.controlHeads.encode !== "function" ||
    typeof codec.metadata.controlHeads.decode !== "function" ||
    typeof codec.references.encode !== "function" ||
    typeof codec.references.decode !== "function" ||
    !codec.references.objectSuffix ||
    (codec.references.objectSuffix.kind !== "unsupported" &&
      (codec.references.objectSuffix.kind !== "supported" ||
        typeof codec.references.objectSuffix.create !== "function" ||
        typeof codec.references.objectSuffix.parse !== "function" ||
        typeof codec.references.objectSuffix.verify !== "function"))
  )
    throw new TypeError("Physical codec does not implement the required codec contracts");

  requireMethods("RecordCodec", codec.records, [
    "resourceBounds",
    "capabilities",
    "encodeDetailed",
    "encode",
    "finalize",
    "finalizationWorkingBytes",
    "decode",
    "validate",
    "serializedSize",
    "logicalSize",
    "planStorageRead",
    "verifyReference",
    "decodeFields",
  ]);
  requireMethods("IndexPageCodec", codec.pages, ["encode", "decode", "measure", "cloneForStaging"]);
  requireRepresentation("IndexPageCodec.keyRepresentation", codec.pages.keyRepresentation);
  requireRepresentation("IndexPageCodec.valueRepresentation", codec.pages.valueRepresentation);
  if (codec.metadata === null || typeof codec.metadata !== "object")
    throw new TypeError("MetadataCodec must be an object");
  for (const family of metadataFamilies) {
    const operation = Reflect.get(codec.metadata, family);
    if (operation === undefined || operation === null)
      throw new TypeError(`MetadataCodec.${family} is required by the PhysicalCodec contract`);
    requireMethods(`MetadataCodec.${family}`, operation, ["encode", "decode"]);
  }
  requireMethods("ReferenceCodec", codec.references, [
    "encode",
    "decode",
    "validate",
    "encodeObjectDescriptor",
    "decodeObjectDescriptor",
    "encodeIndexNodeDescriptor",
    "decodeIndexNodeDescriptor",
    "encodeCommitDescriptor",
    "decodeCommitDescriptor",
  ]);
  if (codec.layouts)
    requireMethods("LayoutCodec", codec.layouts, [
      "compile",
      "encode",
      "decode",
      "identity",
      "isCompatible",
      "describe",
    ]);

  try {
    validateRecordCapabilities(
      codec.records.capabilities(),
      codec.layouts !== undefined,
      "RecordCodec.capabilities()",
    );
  } catch (cause) {
    throw new TypeError(
      cause instanceof Error ? cause.message : "RecordCodec returned invalid capabilities",
      { cause },
    );
  }

  const bounds = codec.records.resourceBounds(0, 0);
  if (
    !bounds ||
    ![
      bounds.retainedBytes,
      bounds.preparationWorkingBytes,
      bounds.finalizationWorkingBytes,
      bounds.verificationWorkingBytes,
      bounds.decodingWorkingBytes,
    ].every((value) => Number.isSafeInteger(value) && value >= 0)
  )
    throw new TypeError("Physical codec returned invalid record resource bounds");
}

function requireMethods(label: string, value: unknown, methods: readonly string[]): void {
  if (value === null || (typeof value !== "object" && typeof value !== "function"))
    throw new TypeError(`${label} must be an object implementing its codec contract`);
  for (const method of methods)
    if (typeof Reflect.get(value, method) !== "function")
      throw new TypeError(`${label}.${method}() is required by the PhysicalCodec contract`);
}

function requireRepresentation(label: string, value: unknown): void {
  if (!value || typeof value !== "object") throw new TypeError(`${label} is required`);
  const kind = Reflect.get(value, "kind");
  if (kind === "tree-default") return;
  if (kind !== "encoded") throw new TypeError(`${label}.kind must be tree-default or encoded`);
  for (const method of ["encode", "decode"])
    if (typeof Reflect.get(value, method) !== "function")
      throw new TypeError(`${label}.${method}() is required for encoded representation`);
}
