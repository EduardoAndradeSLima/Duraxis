import type { CollectionDefinition } from "../catalog/collection-schema-model.js";
export type IdempotencyLedger = Record<string, { id: string; expires: number }>;

export interface Manifest {
  /** @internal */
  readonly physicalLayouts?: ReadonlyMap<string, string>;
  /** @internal */
  readonly physicalLineages?: ReadonlyMap<string, string>;
  /** @internal */
  readonly physicalMaintenance?: ReadonlyMap<string, number>;
  /** @internal Stable identity for a layout-independent physical codec. */
  readonly physicalCodecIdentity?: string;
  readonly format: 1;
  readonly transactionId: string;
  readonly commitHead: string | null;
  readonly primaryRoot: string | null;
  readonly indexRoots: ReadonlyMap<string, string | null>;
  readonly catalog: ReadonlyMap<string, CollectionDefinition>;
}

export interface Snapshot {
  readonly manifest: Manifest;
  readonly storageVersion: string | null;
}

export function emptyManifest(): Manifest {
  return {
    format: 1,
    transactionId: "",
    commitHead: null,
    primaryRoot: null,
    indexRoots: new Map(),
    catalog: new Map(),
  };
}

export interface AtomicControlHead {
  readonly format: 1;
  readonly controlRevision: string;
  readonly dataGeneration: string;
  readonly manifest: Record<string, unknown>;
  readonly lockRoot: string | null;
  readonly leaseRoot: string | null;
  readonly fencingSequence: string;
  readonly outcomeRoot: string | null;
}

export interface CommitRecord {
  readonly format: 1;
  readonly transactionId: string;
  readonly previous: string | null;
}

export interface OwnershipLock {
  readonly ownerId: string;
  readonly fencingToken: string;
}

export interface OwnershipLease extends OwnershipLock {
  readonly lockCount: number;
  readonly outcome?: "committed" | "aborted";
  readonly priority: string;
  readonly expiresAt: number;
  readonly state: "active" | "revoked";
}

export interface PhysicalMigrationProgress {
  source: string;
  sourceGeneration: string;
  schemas: string;
  targetEngine: string;
  phase:
    "copy" | "raw" | "administration" | "verify-source" | "verify-target" | "ready" | "cutover";
  position: number;
  cursor: string | null;
  records: number;
  destinationGeneration: string;
}

export type DurableOutcome = "committed" | "not_committed" | "unknown";
