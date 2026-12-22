import type {
  DocumentRecord,
  CollectionDefinition,
} from "../../catalog/collection-schema-model.js";
import type {
  ResourceLimits,
  ResourceReservation,
  ResourceScope,
} from "../../resources/resource-manager.js";
import type { StorageDriver } from "@duraxis/storage";
import type {
  RecordCodecCapabilities,
  RecordDecodingContext,
  RecordProjectionRead,
} from "./physical-codec.js";
export type { RecordFieldRange, RecordProjection, RecordProjectionRead } from "./physical-codec.js";
export interface RecordReadContext extends RecordDecodingContext {
  readonly entity?: string;
  readonly storage: StorageDriver;
  readonly resources?: ResourceScope;
  readonly signal?: AbortSignal;
}

export interface RecordWritePlan {
  readonly cacheKey: string;
  readonly workingBytes?: number;
  encode(): Uint8Array;
  reference(bytes: Uint8Array): string;
}

export interface RecordReadPlan {
  readonly maxBytes: number;
  readonly capabilities?: RecordCodecCapabilities;
  readonly projection?: RecordProjectionRead;
  readonly decoding: RecordDecodingContext;
}

export interface RecordStorageStrategy {
  workload?(entity: string): {
    samples: number;
    confidence: number;
    writes: number;
    writeBytes: number;
    codecMs: number;
    groups: readonly { fields: readonly string[] | undefined; weight: number }[];
  };
  policyForLayout?(
    reference: string,
    context?: RecordReadContext,
  ): Promise<"compact" | "grouped" | "selective">;
  observeRead?(
    entity: string,
    fields: readonly string[] | undefined,
    event: { requests: number; bytes: number; decodedBytes: number; cacheHits: number },
  ): void;
  observeWrite?(entity: string, bytes: number, codecMs: number): void;
  estimateRead?(
    bytes: Uint8Array,
    fields?: readonly string[],
  ): { requests: number; bytes: number; decodedBytes: number };
  copyBytes(bytes: Uint8Array): Uint8Array;
  logicalBytes(bytes: Uint8Array): number;
  retainedBytes?(bytes: Uint8Array): number;
  takePreparedReservation?(bytes: Uint8Array): ResourceReservation | undefined;
  restorePreparedReservation?(bytes: Uint8Array, reservation: ResourceReservation): void;
  discardPrepared?(bytes: Uint8Array, reservation?: ResourceReservation): void;
  releaseValidation?(bytes: Uint8Array): void;
  prepareDocument(
    document: DocumentRecord,
    schema: CollectionDefinition,
    previousLayout: string | undefined,
    limits: Readonly<ResourceLimits>,
    resources?: ResourceScope,
    signal?: AbortSignal,
    policy?: "compact" | "grouped" | "selective",
    encoding?: { readonly bytes: number; readonly depth: number },
    inputReserved?: boolean,
  ): Promise<Uint8Array>;
  referencedLayouts?(reference: string): readonly string[];
  verifyStored?(reference: string, bytes: Uint8Array, context?: RecordReadContext): Promise<void>;
  validateRecord(bytes: Uint8Array, context?: RecordReadContext): void | Promise<void>;
  assertConversionSupported(): void;
  decode(
    bytes: Uint8Array,
    maxBytes?: number,
    context?: RecordDecodingContext,
    resources?: ResourceScope,
  ): DocumentRecord;
  planWrite(bytes: Uint8Array, document: boolean): RecordWritePlan;
  planRead(
    reference: string,
    documentLimit: number,
    storageLimit: number,
    context?: RecordReadContext,
  ): RecordReadPlan | Promise<RecordReadPlan>;
  verifyReference(
    reference: string,
    bytes: Uint8Array,
    context?: RecordReadContext,
  ): void | Promise<void>;
}
