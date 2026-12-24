import type {
  DocumentRecord,
  CollectionDefinition,
} from "../../catalog/collection-schema-model.js";
import type { BPlusTreeNode, EncodedKey, EncodedValue } from "../../indexes/bptree/bptree-node.js";
import type { ResourceLimits } from "../../resources/resource-manager.js";
import type { StorageRangeObject } from "@duraxis/storage";
import type { StatisticsMetadata } from "../../query/statistics/statistics.types.js";
import type {
  CommitRecord,
  AtomicControlHead,
  DurableOutcome,
  IdempotencyLedger,
  Manifest,
  OwnershipLock,
  OwnershipLease,
  PhysicalMigrationProgress,
} from "../../commit/metadata-models.js";

export interface IndexPageCodec {
  readonly maxBytes: number;
  encode(node: BPlusTreeNode): Uint8Array;
  decode(bytes: Uint8Array): BPlusTreeNode;
  measure(node: BPlusTreeNode): number;
  cloneForStaging(node: BPlusTreeNode): BPlusTreeNode;
  readonly keyRepresentation:
    | { readonly kind: "tree-default" }
    | {
        readonly kind: "encoded";
        encode(key: Uint8Array): Uint8Array;
        decode(key: EncodedKey): Uint8Array;
      };
  readonly valueRepresentation:
    | { readonly kind: "tree-default" }
    | {
        readonly kind: "encoded";
        encode(value: Uint8Array): Uint8Array;
        decode(value: EncodedValue): Uint8Array;
      };
}

export interface IndexPagePolicy {
  readonly leafBytes?: number;
  readonly internalBytes?: number;
  readonly targetOccupancy?: number;
  readonly maxKeys: number;
  readonly maxNodeBytes: number;
}

export interface PersistedIndexPolicy {
  readonly maxKeys: number;
  readonly maxNodeBytes: number;
}

export interface RecordFieldRange {
  readonly valueOffset?: number;
  readonly valueLength?: number;
  readonly field: string;
  readonly offset: number;
  readonly length: number;
  readonly digest: string;
}

export interface RecordProjection {
  readonly inlineFields?: readonly { readonly field: string; readonly value: unknown }[];
  readonly missingFields?: readonly string[];
  readonly logicalBytes: number;
  readonly recordBytes: number;
  readonly fields: readonly RecordFieldRange[];
  readonly cacheBytes: number;
}

export type ProjectionFieldDecoder =
  | {
      readonly kind: "individual";
      decodeField(bytes: Uint8Array, field: RecordFieldRange): unknown;
    }
  | {
      readonly kind: "coalesced";
      decodeField(bytes: Uint8Array, field: RecordFieldRange): unknown;
      decodeFields(
        bytes: Uint8Array,
        fields: readonly RecordFieldRange[],
      ): ReadonlyMap<string, unknown>;
    };

export interface RecordProjectionRead {
  readonly range: { readonly offset: number; readonly length: number };
  readonly expectedDigest: string;
  readonly recordBytes: number;
  workingBytes(cached: boolean): number;
  decodeMetadata(response: StorageRangeObject): RecordProjection;
  validateFieldResponse(
    response: StorageRangeObject | undefined | null,
    range: { readonly offset: number; readonly length: number },
    version: string,
  ): StorageRangeObject;
  readonly fieldDecoder: ProjectionFieldDecoder;
}

/** Runtime capabilities are described as operations, not format-name switches. */
export interface RecordCodecCapabilities {
  readonly encode:
    | { readonly kind: "schema-independent" }
    | { readonly kind: "schema-dependent"; readonly layoutRequired: boolean };
  readonly decode: { readonly kind: "complete-record"; readonly layoutRequired: boolean };
  readonly validation:
    { readonly kind: "decode-once" } | { readonly kind: "independent-structure" };
  readonly fieldDecode:
    | { readonly kind: "whole-record-projection" }
    | { readonly kind: "serialized-field-selective"; readonly layoutRequired: boolean }
    | { readonly kind: "unsupported" };
  readonly fieldRead:
    | { readonly kind: "whole-record" }
    | { readonly kind: "storage-ranges"; readonly authentication: "none" | "per-field" }
    | { readonly kind: "unsupported" };
  readonly rewrite: { readonly kind: "unsupported" } | { readonly kind: "reencode" };
  readonly sizes: {
    readonly serialized: true;
    readonly logical: true;
  };
}

export interface AuthenticatedRangeDirectory {
  readonly kind: "authenticated-directory";
  readonly offset: number;
  readonly length: number;
  readonly digest: string;
}

export type RecordStorageReadOperation =
  | { readonly kind: "complete-record" }
  | { readonly kind: "authenticated-ranges"; readonly plan: RecordProjectionRead };

export interface RecordDecodingLimits {
  readonly logicalDocumentBytes?: number;
  readonly persistedBytes?: number;
  readonly structuralBytes?: number;
  readonly structuralDepth?: number;
}

export interface RecordDecodingContext {
  readonly schema?: CollectionDefinition;
  readonly layout?: unknown;
  readonly reference?: RecordReadRepresentation;
  /** Original immutable storage reference, including when no representation descriptor exists. */
  readonly authenticatedReference?: string;
  readonly limits?: RecordDecodingLimits;
}

export type RecordValidationResult =
  | { readonly kind: "structural-only" }
  | { readonly kind: "decoded-document"; readonly document: DocumentRecord };

export interface RecordCodecResourceBounds {
  /** Maximum retained byte storage for one prepared record and its persisted representation. */
  readonly retainedBytes: number;
  /** Temporary allocations needed before/during preparation, excluding retained buffers. */
  readonly preparationWorkingBytes: number;
  /** Temporary allocations needed while finalizing a prepared record. */
  readonly finalizationWorkingBytes: number;
  /** Temporary allocations needed for structural verification and authentication. */
  readonly verificationWorkingBytes: number;
  /** Temporary allocations needed for complete or selective decoding. */
  readonly decodingWorkingBytes: number;
}

export interface RecordCodec {
  /** Conservative admission bounds; custom codecs must include their framing and temporary buffers. */
  resourceBounds(logicalBytes: number, persistedBytes?: number): RecordCodecResourceBounds;
  capabilities(
    representation?: RecordEncodingRepresentation,
    layout?: unknown,
  ): RecordCodecCapabilities;
  encodeDetailed(
    value: DocumentRecord,
    schema?: CollectionDefinition,
    layout?: unknown,
    limits?: Readonly<ResourceLimits>,
    encoding?: { readonly bytes: number; readonly depth: number },
  ): RecordEncodingDescriptor;
  encode(
    value: DocumentRecord,
    schema?: CollectionDefinition,
    layout?: unknown,
    limits?: Readonly<ResourceLimits>,
    encoding?: { readonly bytes: number; readonly depth: number },
  ): Uint8Array;
  /** Converts prepared logical bytes to the stored representation; identity where not needed. */
  finalize(bytes: Uint8Array): Uint8Array;
  finalizationWorkingBytes(preparedBytes: Uint8Array): number;
  decode(
    bytes: Uint8Array,
    schema?: CollectionDefinition,
    layout?: unknown,
    maxDocumentBytes?: number,
    reference?: RecordReadRepresentation,
    context?: RecordDecodingContext,
  ): DocumentRecord;
  /** Validates persisted structure and materializes only when validation requires it. */
  validate(bytes: Uint8Array, context?: RecordDecodingContext): RecordValidationResult;
  serializedSize(value: DocumentRecord, schema?: CollectionDefinition, layout?: unknown): number;
  logicalSize(value: DocumentRecord, schema?: CollectionDefinition, layout?: unknown): number;
  /** Returns a range plan only when this stored reference names a range-readable record. */
  planStorageRead(
    reference: string | RecordReadRepresentation,
    layout?: unknown,
  ): RecordStorageReadOperation;
  verifyReference(reference: string | RecordReadRepresentation, bytes: Uint8Array): void;
  decodeFields(
    bytes: Uint8Array,
    fields: readonly string[],
    schema?: CollectionDefinition,
    layout?: unknown,
    context?: RecordDecodingContext,
  ): ReadonlyMap<string, unknown>;
}

export type RecordEncodingRepresentation =
  | {
      readonly kind: "self-describing";
      readonly formatIdentity?: string;
      readonly selectiveRead?: AuthenticatedRangeDirectory;
    }
  | {
      readonly kind: "layout-bound";
      readonly layoutIdentity: string;
      readonly metadataBytes: number;
      readonly metadataDigest?: string;
      readonly selectiveRead?: AuthenticatedRangeDirectory;
    };

export interface RecordEncodingDescriptor {
  /** Prepared bytes consumed by the engine's write plan. */
  readonly bytes: Uint8Array;
  /** Finalized stored bytes. */
  readonly persistedBytes: Uint8Array;
  readonly preparedSize: number;
  readonly serializedSize: number;
  readonly logicalSize: number;
  readonly integrity: { readonly algorithm: "sha-256"; readonly digest: string };
  readonly representation: RecordEncodingRepresentation;
}

export interface RecordReadRepresentation {
  readonly serializedSize: number;
  readonly integrity: { readonly algorithm: "sha-256"; readonly digest: string };
  readonly representation: RecordEncodingRepresentation;
}

export interface ObjectReferenceDescriptor {
  readonly objectId: Uint8Array;
  readonly serializedSize?: number;
  readonly integrity: { readonly algorithm: "sha-256"; readonly digest: string };
  readonly representation: RecordEncodingRepresentation;
}

export interface IndexNodeReferenceDescriptor {
  readonly objectId: Uint8Array;
  readonly integrity: { readonly algorithm: "sha-256"; readonly digest: string };
  readonly pagePolicy: IndexPagePolicy;
}

export interface CommitReferenceDescriptor {
  readonly transactionId: string;
  readonly integrity: { readonly algorithm: "sha-256"; readonly digest: string };
}

export interface MetadataCodec {
  readonly maxBytes: number;
  readonly outcomes: OutcomeMetadataCodec;
  readonly commits: MetadataFamilyCodec<CommitRecord>;
  readonly sequences: MetadataFamilyCodec<Readonly<Record<string, number>>>;
  readonly idempotency: MetadataFamilyCodec<IdempotencyLedger>;
  readonly locks: MetadataFamilyCodec<OwnershipLock>;
  readonly leases: MetadataFamilyCodec<OwnershipLease>;
  readonly migrations: MetadataFamilyCodec<PhysicalMigrationProgress>;
  readonly indexPolicies: MetadataFamilyCodec<PersistedIndexPolicy>;
  readonly statistics: MetadataFamilyCodec<StatisticsMetadata>;
  readonly manifests: MetadataFamilyCodec<Manifest>;
  readonly controlHeads: MetadataFamilyCodec<AtomicControlHead>;
}

export interface MetadataFamilyCodec<T> {
  encode(value: T, context: MetadataContext): Uint8Array;
  decode(bytes: Uint8Array, context: MetadataContext): T;
}

export interface OutcomeMetadataCodec {
  encode(value: OutcomeMetadata, context: MetadataContext): Uint8Array;
  decode(bytes: Uint8Array, expectedIdentity: string, context: MetadataContext): OutcomeMetadata;
}

export interface OutcomeMetadata {
  readonly id: string;
  readonly status: Exclude<DurableOutcome, "unknown">;
}

/** Namespace binding is explicit and independent of the selected engine. */
export type MetadataContext =
  { readonly scope: "global" } | { readonly scope: "namespace"; readonly namespace: string };

export type MetadataFamily =
  | "manifest"
  | "control-head"
  | "commit"
  | "statistics"
  | "lock"
  | "lease"
  | "outcome"
  | "idempotency"
  | "sequences"
  | "migration"
  | "index-policy";

export interface ReferenceCodec {
  encode(value: string, context?: { readonly prefix?: string }): Uint8Array;
  decode(bytes: Uint8Array, context?: { readonly prefix?: string }): string;
  validate(value: string): void;
  readonly objectSuffix:
    | { readonly kind: "unsupported" }
    | {
        readonly kind: "supported";
        create(
          bytes: Uint8Array,
          representation?: RecordEncodingRepresentation,
        ): string | undefined;
        parse(suffix: string): {
          readonly serializedSize: number;
          readonly metadataSize: number;
          readonly metadataDigest?: string;
          readonly range?: { readonly offset: number; readonly length: number };
          readonly representation?: RecordEncodingRepresentation;
        };
        verify(suffix: string | undefined, bytes: Uint8Array): void;
      };
  encodeObjectDescriptor(value: ObjectReferenceDescriptor): Uint8Array;
  decodeObjectDescriptor(bytes: Uint8Array): ObjectReferenceDescriptor;
  encodeIndexNodeDescriptor(value: IndexNodeReferenceDescriptor): Uint8Array;
  decodeIndexNodeDescriptor(bytes: Uint8Array): IndexNodeReferenceDescriptor;
  encodeCommitDescriptor(value: CommitReferenceDescriptor): Uint8Array;
  decodeCommitDescriptor(bytes: Uint8Array): CommitReferenceDescriptor;
}

export interface LayoutCodec {
  compile(
    schema: CollectionDefinition,
    previous?: unknown,
    policy?: "compact" | "grouped" | "selective",
  ): unknown;
  encode(layout: unknown): Uint8Array;
  decode(bytes: Uint8Array): unknown;
  identity(layout: unknown): string;
  isCompatible(layout: unknown, schema: CollectionDefinition): boolean;
  describe(layout: unknown): {
    readonly entity: string;
    readonly recordPolicy: "compact" | "grouped" | "selective";
  };
}

/** Engine-independent serialization components selected at the composition root. */
export interface PhysicalCodec {
  readonly id: string;
  /** Stable identity of the persisted representation, independent of the class name. */
  readonly formatIdentity: string;
  readonly records: RecordCodec;
  readonly pages: IndexPageCodec;
  readonly metadata: MetadataCodec;
  readonly references: ReferenceCodec;
  readonly layouts?: LayoutCodec;
}

export type PhysicalCodecConstructor = new () => PhysicalCodec;
