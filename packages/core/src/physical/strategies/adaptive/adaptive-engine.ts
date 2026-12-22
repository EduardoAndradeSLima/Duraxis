import { storedSchema } from "../../../security/encrypted-document.js";
import { PhysicalWorkloads } from "./workload.js";
import { RecordWorkloads } from "./record-workload.js";
import { sha256 } from "../../../integrity/integrity.js";
import {
  resolveOptimizerOptions,
  type OptimizerOptions,
} from "../../../query/planner/optimizer-options.js";
import type { StorageDriver } from "@duraxis/storage";
import { storageNamespace } from "../../../security/storage-namespace.js";
import {
  databaseScope,
  resourceLimits,
  type ResourceScope,
} from "../../../resources/resource-manager.js";
import { emptyManifest, type Manifest } from "../../../commit/metadata-models.js";
import { normalizeCollection } from "../../../catalog/collection-schema-model.js";
import type { PhysicalStorageContext } from "../../contracts/physical-storage-context.js";
import type {
  PhysicalAdmissionContext,
  PhysicalCompositionAdmission,
} from "../../contracts/physical-storage-strategy.js";
import type { PhysicalStorageOptions } from "../../physical-storage-options.js";
import { createAdaptiveReferences } from "./references.js";
import { createAdaptiveMetadata } from "./metadata.js";
import { AdaptiveLayoutStore } from "./layout-store.js";
import { createAdaptiveRecords, createAdaptivePlainRecords } from "./record-storage.js";
import { recordEncodingRequiresLayout } from "../../shared/records/record-lifecycle.js";
import { createAdaptiveIndexes } from "./adaptive-indexes.js";
import { admitPhysicalComposition } from "../../shared/composition-identity.js";
import type { PhysicalCodec } from "../../contracts/physical-codec.js";
import type { RecordReadContext } from "../../contracts/record-storage-strategy.js";

export function createAdaptiveEngine(
  options: {
    namespace?: string;
    storage: StorageDriver;
    optimizer?: OptimizerOptions;
    physicalStorage: Extract<PhysicalStorageOptions, { strategy: "adaptive" }>;
  },
  codec: PhysicalCodec,
  scope?: ResourceScope,
): PhysicalStorageContext {
  const layoutRequired = recordEncodingRequiresLayout(codec),
    layoutCodec = layoutRequired ? codec.layouts : undefined,
    namespace = storageNamespace(options.namespace),
    references = createAdaptiveReferences(namespace.namespace, codec.references, layoutCodec);

  const resources = scope ?? databaseScope(resourceLimits());

  const workloads = new PhysicalWorkloads(resources);

  const recordWorkloads = new RecordWorkloads(resources);
  const observeWorkload = options.physicalStorage.maintenance?.observeWorkload !== false;

  const decisions = new Map<string, unknown>(),
    decisionReservation = resources.reserve({});

  const optimizer = resolveOptimizerOptions(
    options.optimizer,
    options.storage.capabilities?.costProfile,
  );

  const indexOptions = structuredClone(options.physicalStorage.indexes);

  let physicalIdentity = "";

  const metadata = createAdaptiveMetadata(
    namespace.namespace,
    references,
    {
      snapshot: () => ({ indexes: workloads.snapshot(), records: recordWorkloads.snapshot() }),
      restore: (value) => {
        if (!value || typeof value !== "object" || Array.isArray(value))
          throw new Error("Invalid physical statistics");

        const indexes = Reflect.get(value, "indexes"),
          records = Reflect.get(value, "records");
        if (
          indexes &&
          typeof indexes === "object" &&
          !Array.isArray(indexes) &&
          Reflect.get(indexes, "identity") === physicalIdentity
        ) {
          workloads.restore(indexes);
          recordWorkloads.restore(records);
        }
      },
    },
    {
      requiresLayouts: layoutRequired,
      codecIdentity: codec.formatIdentity,
      legacyCodecIdentity: codec.id,
    },
    codec.metadata,
  );

  const layouts = layoutCodec
    ? new AdaptiveLayoutStore(options.storage, references, resources, layoutCodec)
    : undefined;

  const policy = options.physicalStorage.records?.policy ?? "compact";

  if (!["compact", "grouped", "selective"].includes(policy))
    throw new TypeError("Invalid APSE record policy");

  async function verifyCodecCatalog(manifest: Manifest, context: RecordReadContext): Promise<void> {
    if (
      manifest.physicalCodecIdentity !== undefined &&
      manifest.physicalCodecIdentity !== codec.formatIdentity
    )
      throw new Error("Physical codec identity does not match persisted catalog");
    if (!layouts) {
      if (manifest.physicalCodecIdentity !== undefined) return;
      for (const [name, schema] of manifest.catalog) {
        const expected = references.layoutKey(
          sha256(Buffer.from(JSON.stringify([codec.id, normalizeCollection(schema)]))),
        );
        if (manifest.physicalLayouts?.get(name) !== expected)
          throw new Error("Physical codec identity does not match persisted catalog");
      }
      return;
    }
    for (const [name, schema] of manifest.catalog) {
      const reference = manifest.physicalLayouts?.get(name);
      if (!reference || !manifest.physicalLineages?.has(name))
        throw new Error("Missing transactional layout binding");
      const layout = await layouts.load(
        reference,
        context.signal,
        context.storage,
        context.resources,
      );
      if (
        layoutCodec?.describe(layout).entity !== name ||
        !layoutCodec?.isCompatible(layout, storedSchema(schema))
      )
        throw new Error("Physical layout contradicts transactional schema");
    }
  }

  const physical = Object.freeze<PhysicalStorageContext["physical"]>({
    id: "adaptive-v1",
    codec,
    references,
    metadata,
    maintenanceReadiness(collection, minimumSamples) {
      if (!observeWorkload) return { records: false, indexes: false };
      const records = recordWorkloads.workload(collection);
      return {
        records: records.samples >= minimumSamples && records.confidence >= 0.7,
        indexes: workloads.hasSamples(minimumSamples),
      };
    },
    captureSnapshot(manifest) {
      const identity = sha256(
        Buffer.from(
          JSON.stringify([
            codec.formatIdentity,
            [...(manifest.physicalLayouts ?? [])].sort(),
            [...(manifest.physicalLineages ?? [])].sort(),
            [...manifest.catalog]
              .map(([name, schema]) => [name, normalizeCollection(schema)] as const)
              .sort(([left], [right]) => left.localeCompare(right)),
            ["primary", ...manifest.indexRoots.keys()].sort(),
          ]),
        ),
      );

      workloads.bind(identity);

      if (identity !== physicalIdentity) {
        recordWorkloads.clear();
        physicalIdentity = identity;
      }
    },
    records: layouts
      ? createAdaptiveRecords(
          references,
          layouts,
          policy,
          codec,
          (entity, fields, event) => {
            if (observeWorkload) recordWorkloads.observe(entity, fields, event);
          },
          (entity) => recordWorkloads.workload(entity),
          (entity, bytes, codecMs) => {
            if (observeWorkload) recordWorkloads.observeWrite(entity, bytes, codecMs);
          },
        )
      : createAdaptivePlainRecords(
          references,
          codec,
          (entity, fields, event) => {
            if (observeWorkload) recordWorkloads.observe(entity, fields, event);
          },
          (entity) => recordWorkloads.workload(entity),
          (entity, bytes, codecMs) => {
            if (observeWorkload) recordWorkloads.observeWrite(entity, bytes, codecMs);
          },
        ),
    indexes: createAdaptiveIndexes(
      indexOptions,
      optimizer.storageProfile,
      optimizer.objective,
      (name, decision) => {
        if (decisions.size >= 256 && !decisions.has(name))
          decisions.delete(decisions.keys().next().value!);

        decisionReservation.resize({
          workingBytes: (decisions.size + Number(!decisions.has(name))) * 4096,
        });

        decisions.set(name, decision);
      },
      "coordination",
      (name, event) => {
        if (observeWorkload) workloads.observe(name, event);
      },
      (name) => workloads.get(name),
      codec.pages,
      references,
    ),
    diagnostics() {
      return {
        ...(layouts ? { layouts: layouts.metrics() } : {}),
        recordObservations: recordWorkloads.snapshot(),
        observations: workloads.snapshot(),
        decisions: structuredClone(Object.fromEntries(decisions)),
      };
    },
    verifyCatalog(manifest, context) {
      return verifyCodecCatalog(manifest, context);
    },
    async admit(context?: PhysicalAdmissionContext) {
      const storage = context?.storage ?? options.storage;
      const activeResources = context?.resources ?? resources;
      const signal = context?.signal;
      signal?.throwIfAborted();
      const currentAdmission = (async () => {
        const composition = await admitPhysicalComposition(
          storage,
          references.manifestKey,
          { engineIdentity: "adaptive-v1", codecFormatIdentity: codec.formatIdentity },
          metadata.maxManifestBytes,
        );
        const current =
          composition.kind === "initialized"
            ? composition.manifest
            : await storage.get(references.manifestKey, {
                maxBytes: metadata.maxManifestBytes,
                ...(signal ? { signal } : {}),
              });

        if (current) {
          const head = metadata.decodeControlHead(current.data);
          await verifyCodecCatalog(metadata.manifestFromControlHead(head), {
            storage,
            resources: activeResources,
            ...(signal ? { signal } : {}),
          });
          return { kind: "initialized" as const, manifest: current };
        }

        const bytes = metadata.encodeManifest(emptyManifest());

        try {
          const published = await storage.put(references.manifestKey, bytes, {
            condition: { type: "if-absent" },
          });
          if (published.success)
            return {
              kind: "initialized" as const,
              manifest: { data: bytes, version: published.version },
            };
        } catch (error) {
          const observed = await storage.get(references.manifestKey, {
            maxBytes: metadata.maxManifestBytes,
            ...(signal ? { signal } : {}),
          });

          if (!observed) throw error;
          const head = metadata.decodeControlHead(observed.data);
          if (head.controlRevision !== metadata.decodeControlHead(bytes).controlRevision)
            throw error;
          await verifyCodecCatalog(metadata.manifestFromControlHead(head), {
            storage,
            resources: activeResources,
            ...(signal ? { signal } : {}),
          });

          return { kind: "initialized" as const, manifest: observed };
        }

        const observed = await storage.get(references.manifestKey, {
          maxBytes: metadata.maxManifestBytes,
          ...(signal ? { signal } : {}),
        });

        if (!observed) throw new Error("Unresolved APSE namespace initialization");

        const head = metadata.decodeControlHead(observed.data);
        await verifyCodecCatalog(metadata.manifestFromControlHead(head), {
          storage,
          resources: activeResources,
          ...(signal ? { signal } : {}),
        });
        return { kind: "initialized" as const, manifest: observed };
      })();
      return currentAdmission;
    },
    async prepareLayouts(previous, changes, recreated, signal, generation, policies, resources) {
      if (!layouts) {
        const physicalLineages = new Map(previous.physicalLineages);

        for (const [name, schema] of changes) {
          signal?.throwIfAborted();
          if (schema === null) {
            physicalLineages.delete(name);
          } else {
            if (!physicalLineages.has(name) || recreated?.has(name))
              physicalLineages.set(name, generation);
          }
        }

        return {
          physicalLayouts: new Map(),
          physicalLineages,
          physicalCodecIdentity: codec.formatIdentity,
        };
      }
      if (!changes.size)
        return {
          physicalLayouts: previous.physicalLayouts ?? new Map(),
          physicalLineages: previous.physicalLineages ?? new Map(),
        };

      const roots = new Map(previous.physicalLayouts);
      const lineages = new Map(previous.physicalLineages);

      for (const [name, schema] of changes) {
        signal?.throwIfAborted();

        if (schema === null) {
          roots.delete(name);
          lineages.delete(name);
        } else {
          if (!lineages.has(name) || recreated?.has(name)) lineages.set(name, generation);

          roots.set(
            name,
            (
              await layouts.prepare(
                schema,
                recreated?.has(name) ? undefined : roots.get(name),
                policies?.get(name) ??
                  (roots.has(name) && !recreated?.has(name) ? undefined : policy),
                signal,
                resources,
              )
            ).reference,
          );
        }
      }

      return { physicalLayouts: roots, physicalLineages: lineages };
    },
    close() {
      layouts?.close();
      workloads.close();
      recordWorkloads.close();
      decisionReservation.release();
      if (!scope) resources.close();
    },
  });

  return Object.freeze({
    ...namespace,
    manifestKey: references.manifestKey,
    statisticsKey: references.statisticsKey,
    objectPrefix: references.objectPrefix,
    commitPrefix: references.commitPrefix,
    indexNodePrefix: references.indexNodePrefix,
    physical,
  });
}
