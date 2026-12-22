import { storageNamespace } from "../../../security/storage-namespace.js";
import { classicReferences } from "./references/reference-storage.js";
import { createClassicRecords } from "./records/record-storage.js";
import { createClassicIndexes } from "./indexes/index-storage.js";
import { createClassicMetadata } from "./metadata/metadata-storage.js";
import type { PhysicalStorageContext } from "../../contracts/physical-storage-context.js";
import type { PhysicalCodec } from "../../contracts/physical-codec.js";
import type { StorageDriver } from "@duraxis/storage";
import type { ResourceScope } from "../../../resources/resource-manager.js";
import type { Manifest } from "../../../commit/metadata-models.js";
import type { PhysicalAdmissionContext } from "../../contracts/physical-storage-strategy.js";
import { PhysicalLayoutStore } from "../../shared/layouts/layout-store.js";
import { recordEncodingRequiresLayout } from "../../shared/records/record-lifecycle.js";
import { admitPhysicalComposition } from "../../shared/composition-identity.js";

export interface ClassicEngineOptions {
  readonly namespace?: string;
  readonly storage?: StorageDriver;
  readonly resources?: ResourceScope;
}

export function createClassicEngine(
  options: ClassicEngineOptions,
  codec: PhysicalCodec,
): PhysicalStorageContext {
  const layoutRequired = recordEncodingRequiresLayout(codec),
    scope = storageNamespace(options.namespace),
    references = classicReferences(scope.namespace, codec.references, codec.layouts),
    layouts =
      layoutRequired && codec.layouts && options.storage && options.resources
        ? new PhysicalLayoutStore(options.storage, references, options.resources, codec.layouts)
        : undefined;

  const prepareLayouts = layouts
    ? async (
        previous: Manifest,
        changes: ReadonlyMap<
          string,
          import("../../../catalog/collection-schema-model.js").CollectionDefinition | null
        >,
        recreated: ReadonlySet<string> | undefined,
        signal: AbortSignal | undefined,
        generation: string,
        policies?: ReadonlyMap<string, "compact" | "grouped" | "selective">,
        resources?: ResourceScope,
      ) => {
        const physicalLayouts = new Map(previous.physicalLayouts ?? []),
          physicalLineages = new Map(previous.physicalLineages ?? []);
        for (const [name, schema] of changes) {
          signal?.throwIfAborted();
          if (schema === null) {
            physicalLayouts.delete(name);
            physicalLineages.delete(name);
            continue;
          }
          const old = recreated?.has(name) ? undefined : physicalLayouts.get(name),
            prepared = await layouts.prepare(
              schema,
              old,
              policies?.get(name) ?? (old ? undefined : "compact"),
              signal,
              resources,
            );
          physicalLayouts.set(name, prepared.reference);
          if (!physicalLineages.has(name) || recreated?.has(name))
            physicalLineages.set(name, generation || "initial");
        }
        return { physicalLayouts, physicalLineages };
      }
    : undefined;

  const physical = Object.freeze({
    id: "classic-v1",
    codec,
    references,
    records: createClassicRecords(references, codec, layouts),
    indexes: createClassicIndexes(codec.pages),
    metadata: createClassicMetadata(references, codec.metadata, codec.formatIdentity),
    ...(options.storage
      ? {
          admit: (context?: PhysicalAdmissionContext) =>
            admitPhysicalComposition(
              context?.storage ?? options.storage!,
              references.manifestKey,
              { engineIdentity: "classic-v1", codecFormatIdentity: codec.formatIdentity },
              Math.min(16 * 1024 * 1024, codec.metadata.maxBytes),
            ),
        }
      : {}),
    ...(prepareLayouts ? { prepareLayouts } : {}),
    ...(layouts ? { close: () => layouts.close() } : {}),
  });

  return Object.freeze({
    ...scope,
    manifestKey: references.manifestKey,
    statisticsKey: references.statisticsKey,
    objectPrefix: references.objectPrefix,
    commitPrefix: references.commitPrefix,
    indexNodePrefix: references.indexNodePrefix,
    physical,
  });
}
