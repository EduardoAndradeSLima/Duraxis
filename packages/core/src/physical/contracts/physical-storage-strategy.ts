import type { RecordStorageStrategy } from "./record-storage-strategy.js";
import type { IndexStorageStrategy } from "./index-storage-strategy.js";
import type { MetadataStorageStrategy } from "./metadata-storage-strategy.js";
import type { PhysicalReferenceStrategy } from "./physical-reference-strategy.js";
import type { Manifest } from "../../commit/metadata-models.js";
import type { CollectionDefinition } from "../../catalog/collection-schema-model.js";
import type { RecordReadContext } from "./record-storage-strategy.js";
import type { ResourceScope } from "../../resources/resource-manager.js";
import type { PhysicalCodec } from "./physical-codec.js";
import type { StorageDriver, StorageObject } from "@duraxis/storage";

export type PhysicalCompositionAdmission =
  | { readonly kind: "initialized"; readonly manifest: StorageObject }
  | { readonly kind: "admitted" }
  | { readonly kind: "incomplete" };

export interface PhysicalAdmissionContext {
  readonly storage: StorageDriver;
  readonly resources: ResourceScope;
  readonly signal: AbortSignal;
}

export interface PhysicalStorageStrategy {
  readonly codec: PhysicalCodec;
  readonly captureSnapshot?: (manifest: Manifest) => void;
  readonly verifyCatalog?: (manifest: Manifest, context: RecordReadContext) => Promise<void>;
  readonly diagnostics?: () => Readonly<Record<string, unknown>>;
  readonly maintenanceReadiness?: (
    collection: string,
    minimumSamples: number,
  ) => { readonly records: boolean; readonly indexes: boolean };
  readonly admit?: (context?: PhysicalAdmissionContext) => Promise<PhysicalCompositionAdmission>;
  readonly close?: () => void;
  readonly prepareLayouts?: (
    previous: Manifest,
    changes: ReadonlyMap<string, CollectionDefinition | null>,
    recreated: ReadonlySet<string> | undefined,
    signal: AbortSignal | undefined,
    generation: string,
    policies?: ReadonlyMap<string, "compact" | "grouped" | "selective">,
    resources?: ResourceScope,
  ) => Promise<{
    physicalLayouts: ReadonlyMap<string, string>;
    physicalLineages: ReadonlyMap<string, string>;
    physicalCodecIdentity?: string;
  }>;
  readonly id: string;
  readonly records: RecordStorageStrategy;
  readonly indexes: IndexStorageStrategy;
  readonly metadata: MetadataStorageStrategy;
  readonly references: PhysicalReferenceStrategy;
}
