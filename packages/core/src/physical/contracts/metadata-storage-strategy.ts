import type {
  Manifest,
  AtomicControlHead,
  CommitRecord,
  IdempotencyLedger,
  OwnershipLock,
  OwnershipLease,
  DurableOutcome,
  PhysicalMigrationProgress,
} from "../../commit/metadata-models.js";
import type { PersistedStatistics } from "../../query/statistics/statistics.types.js";
import type { CollectionDefinition } from "../../catalog/collection-schema-model.js";

export interface MetadataStorageStrategy {
  encodeMigration(value: PhysicalMigrationProgress): Uint8Array;
  decodeMigration(bytes: Uint8Array): PhysicalMigrationProgress;
  readonly maxManifestBytes: number;
  decodeIdempotency(bytes: Uint8Array): IdempotencyLedger;
  encodeIdempotency(value: IdempotencyLedger): Uint8Array;
  decodeSequences(bytes: Uint8Array): unknown;
  encodeSequences(value: Readonly<Record<string, number>>): Uint8Array;
  encodeOwnership(value: OwnershipLock | OwnershipLease, lease: boolean): Uint8Array;
  decodeOwnership(bytes: Uint8Array, lease: boolean): unknown;
  encodeOutcome(id: string, status: Exclude<DurableOutcome, "unknown">): Uint8Array;
  decodeOutcome(bytes: Uint8Array, id: string): DurableOutcome;
  encodeManifest(value: Manifest): Uint8Array;
  decodeManifest(bytes: Uint8Array): Manifest;
  manifestFromControlHead(value: AtomicControlHead): Manifest;
  encodeControlHead(value: AtomicControlHead): Uint8Array;
  decodeControlHead(bytes: Uint8Array): AtomicControlHead;
  encodeCommitRecord(value: CommitRecord): Uint8Array;
  decodeCommitRecord(bytes: Uint8Array, key: string): CommitRecord;
  encodeStatistics(value: readonly PersistedStatistics[]): Uint8Array;
  decodeStatistics(
    bytes: Uint8Array,
    catalog: ReadonlyMap<string, CollectionDefinition>,
  ): readonly PersistedStatistics[];
}
