import type { StorageKeyManager } from "../security/storage-key-manager.js";
import {
  normalizePhysicalStorage,
  type PublicStorageContext,
} from "../physical/public-boundary.js";
import { standalonePhysicalStorage } from "../physical/public-boundary.js";
import { publishControlHead } from "../commit/publish-control-head.js";
import { OutcomeTable } from "../recovery/outcome-table.js";
import { PrimaryKeyCodec, decodePrimaryIdentity } from "../generation/primary-key.js";
import { primaryType, type CollectionDefinition } from "../catalog/collection-schema-model.js";
import type { ResourceScope } from "../resources/resource-manager.js";
import { randomUUID } from "node:crypto";
import type { StorageDriver } from "@duraxis/storage";
import { emptyManifest, type AtomicControlHead, type Snapshot } from "../commit/metadata-models.js";
import type { PhysicalStorageContext } from "../physical/contracts/physical-storage-context.js";
import { OwnershipTables, type OwnershipLease, type OwnershipLock } from "./ownership-tables.js";
import { TransactionConflictError } from "../errors/transaction-conflict.error.js";

const DEFAULT_RECOVERY_CLOCK_SKEW_MS = 5_000;

export enum TransactionConcurrency {
  OPTIMISTIC = "optimistic",
  PESSIMISTIC_WRITE = "pessimistic_write",
}

export interface ConcurrencyMetrics {
  activeLocks: number;
  acquiredLocks: number;
  releasedLocks: number;
  contendedLocks: number;
  lockWaitMs: number;
  lockHoldMs: number;
  lockTimeouts: number;
  activeLeases: number;
  leaseRenewals: number;
  leaseRevocations: number;
  fencingRejections: number;
  deadlockPreventions: number;
  controlCasConflicts: number;
  recordConflicts: number;
  predicateConflicts: number;
  rebaseAttempts: number;
  successfulRebases: number;
  snapshotAdvancements: number;
  rejectedSnapshotAdvancements: number;
  unknownControlOutcomes: number;
  unknownCommitOutcomes: number;
}

export function createConcurrencyMetrics(): ConcurrencyMetrics {
  return {
    activeLocks: 0,
    acquiredLocks: 0,
    releasedLocks: 0,
    contendedLocks: 0,
    lockWaitMs: 0,
    lockHoldMs: 0,
    lockTimeouts: 0,
    activeLeases: 0,
    leaseRenewals: 0,
    leaseRevocations: 0,
    fencingRejections: 0,
    deadlockPreventions: 0,
    controlCasConflicts: 0,
    recordConflicts: 0,
    predicateConflicts: 0,
    rebaseAttempts: 0,
    successfulRebases: 0,
    snapshotAdvancements: 0,
    rejectedSnapshotAdvancements: 0,
    unknownControlOutcomes: 0,
    unknownCommitOutcomes: 0,
  };
}

export type ConcurrencyObserver = (metric: keyof ConcurrencyMetrics, amount?: number) => void;

export interface LockOptions {
  mode?: "pessimistic_write";
  onLocked?: "wait" | "nowait" | "skip_locked";
  timeout?: number;
  signal?: AbortSignal;
  snapshotAdvancement?: boolean;
  recoveryClockSkewMs?: number | false;
  ancestorTransactionIds?: readonly string[];
}

export function assertLockOptions(options: LockOptions): void {
  if (options.mode !== undefined && options.mode !== "pessimistic_write")
    throw new Error("Unsupported lock mode");

  if (options.signal !== undefined && !(options.signal instanceof AbortSignal))
    throw new Error("Invalid lock cancellation signal");

  if (
    options.ancestorTransactionIds &&
    (!Array.isArray(options.ancestorTransactionIds) ||
      options.ancestorTransactionIds.length > 32 ||
      options.ancestorTransactionIds.some(
        (id) =>
          typeof id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id),
      ))
  )
    throw new Error("Invalid transaction ancestry");

  if (
    options.onLocked !== undefined &&
    options.onLocked !== "wait" &&
    options.onLocked !== "nowait" &&
    options.onLocked !== "skip_locked"
  )
    throw new Error("Unsupported lock contention policy");

  if (
    options.timeout !== undefined &&
    (!Number.isSafeInteger(options.timeout) || options.timeout < 0 || options.timeout > 30000)
  )
    throw new Error("Invalid lock timeout");

  if (options.snapshotAdvancement !== undefined && typeof options.snapshotAdvancement !== "boolean")
    throw new Error("Invalid snapshot advancement policy");

  if (
    options.recoveryClockSkewMs !== undefined &&
    options.recoveryClockSkewMs !== false &&
    (typeof options.recoveryClockSkewMs !== "number" ||
      !Number.isSafeInteger(options.recoveryClockSkewMs) ||
      options.recoveryClockSkewMs < 0 ||
      options.recoveryClockSkewMs > 300000)
  )
    throw new Error("Invalid recovery clock skew assumption");
}

export class LockUnavailableError extends Error {}
export class DeadlockPreventionError extends Error {}
export class LockOwnershipLostError extends Error {}

export interface TransactionOwnership extends OwnershipLock {}

export class RecordLockManager {
  private readonly maxReadBytes: number;
  private readonly keys: PhysicalStorageContext;
  public readonly tables: OwnershipTables;

  private pendingOwnershipValue?: TransactionOwnership;

  public get pendingOwnership(): TransactionOwnership | undefined {
    return this.pendingOwnershipValue;
  }

  constructor(
    storage: StorageDriver,
    keys?: StorageKeyManager,
    maxReadBytes?: number,
    resources?: ResourceScope | undefined,
    observe?: ConcurrencyObserver,
  );
  /** @internal */
  constructor(
    storage: StorageDriver,
    keys?: PublicStorageContext,
    maxReadBytes?: number,
    resources?: ResourceScope | undefined,
    observe?: ConcurrencyObserver,
  );
  public constructor(
    private readonly storage: StorageDriver,
    keys: PublicStorageContext = standalonePhysicalStorage(),
    maxReadBytes?: number,
    public resources?: ResourceScope,
    private readonly observe: ConcurrencyObserver = () => {},
  ) {
    keys = normalizePhysicalStorage(keys);
    this.keys = keys;
    maxReadBytes =
      maxReadBytes === undefined ? keys.physical.metadata.maxManifestBytes : maxReadBytes;
    this.maxReadBytes = maxReadBytes;
    if (!Number.isSafeInteger(maxReadBytes) || maxReadBytes < 1)
      throw new Error("Invalid ownership read limit");

    this.tables = new OwnershipTables(
      {
        capabilities: storage.capabilities,
        get: (key, options) =>
          storage.get(key, {
            ...options,
            maxBytes: Math.min(maxReadBytes, options?.maxBytes ?? 1024 * 1024),
          }),
        put: storage.put.bind(storage),
        delete: storage.delete.bind(storage),
        list: storage.list.bind(storage),
      },
      keys,
      resources,
    );
  }

  public async load(): Promise<{ head: AtomicControlHead; version: string | null }> {
    const value = await this.storage.get(this.keys.manifestKey, {
      maxBytes: Math.min(this.maxReadBytes, this.keys.physical.metadata.maxManifestBytes),
    });

    return {
      head: this.keys.physical.metadata.decodeControlHead(
        value?.data ?? this.keys.physical.metadata.encodeManifest(emptyManifest()),
      ),
      version: value?.version ?? null,
    };
  }

  public async publish(
    head: AtomicControlHead,
    version: string | null,
    reconcile?: (head: AtomicControlHead) => Promise<boolean>,
  ): Promise<{ head: AtomicControlHead; version: string } | null> {
    try {
      const result = await publishControlHead(this.storage, this.keys, head, version);

      if (!result.success) this.observe("controlCasConflicts");

      return result.success ? { head, version: result.version } : null;
    } catch (error) {
      this.observe("unknownControlOutcomes");

      const current = await this.load();

      if (
        current.head.controlRevision === head.controlRevision ||
        (reconcile && (await reconcile(current.head)))
      )
        return { head: current.head, version: current.version! };

      throw error;
    }
  }

  public async acquire(
    resource: string | null,
    identity: TransactionOwnership | undefined,
    options: LockOptions = {},
    transactionId?: string,
    validateSchema = false,
  ) {
    return this.acquireBatch(
      resource === null ? [] : [resource],
      identity,
      options,
      transactionId,
      validateSchema,
    );
  }

  public async acquireBatch(
    requested: readonly string[],
    identity: TransactionOwnership | undefined,
    options: LockOptions = {},
    transactionId?: string,
    validateSchema = false,
  ): Promise<{ identity: TransactionOwnership; snapshot: Snapshot; resources: readonly string[] }> {
    assertLockOptions(options);

    if (!Array.isArray(requested) || requested.length > 64)
      throw new Error("Invalid lock batch size");

    const recoveryClockSkewMs = options.recoveryClockSkewMs ?? DEFAULT_RECOVERY_CLOCK_SKEW_MS;

    const resources = [...new Set(requested)].sort();
    const deadline = performance.now() + (options.timeout ?? 5000);
    const started = performance.now();

    let contended = false;

    try {
      for (let attempt = 0; attempt < 128; attempt++) {
        options.signal?.throwIfAborted();

        const { head, version } = await this.load();

        if (validateSchema) {
          const catalog = head.manifest.catalog as Readonly<Record<string, CollectionDefinition>>;

          for (const resource of resources) {
            const slash = resource.indexOf("/"),
              collection = resource.slice(0, slash);

            const schema = Object.hasOwn(catalog, collection) ? catalog[collection] : undefined;

            if (!schema) throw new Error(`Unknown collection: ${collection}`);

            PrimaryKeyCodec.normalize(
              primaryType(schema),
              decodePrimaryIdentity(resource.slice(slash + 1)),
            );
          }
        }

        let lease = identity ? await this.tables.lease(head.leaseRoot, identity.ownerId) : null;

        if (
          identity &&
          (!lease ||
            lease.state !== "active" ||
            lease.fencingToken !== identity.fencingToken ||
            lease.expiresAt <= Date.now())
        ) {
          this.observe("fencingRejections");
          throw new LockOwnershipLostError("Transaction lease lost");
        }

        const leases = new Map<string, OwnershipLease>();
        const changed = new Map<string, OwnershipLease>();

        const grants: string[] = [],
          replacements: { resource: string; holder: OwnershipLease | null }[] = [];

        let wait = false;

        for (const resource of resources) {
          const lock = await this.tables.lock(head.lockRoot, resource);

          let holder = lock
            ? (leases.get(lock.ownerId) ?? (await this.tables.lease(head.leaseRoot, lock.ownerId)))
            : null;

          if (lock && (!holder || holder.fencingToken !== lock.fencingToken))
            throw new Error("Corrupt lock ownership");

          if (holder) leases.set(holder.ownerId, holder);

          if (
            identity &&
            lock?.ownerId === identity.ownerId &&
            lock.fencingToken === identity.fencingToken
          ) {
            grants.push(resource);
            continue;
          }

          if (holder?.state === "active") {
            if (
              typeof recoveryClockSkewMs === "number" &&
              holder.expiresAt + recoveryClockSkewMs < Date.now()
            ) {
              holder = { ...holder, state: "revoked", outcome: "aborted" };
              changed.set(holder.ownerId, holder);
              leases.set(holder.ownerId, holder);
            } else {
              if (!contended) {
                contended = true;
                this.observe("contendedLocks");
              }
              if (options.ancestorTransactionIds?.includes(holder.ownerId)) {
                this.observe("deadlockPreventions");
                throw new DeadlockPreventionError("Nested transaction cannot wait on its ancestor");
              }
              if (options.onLocked === "skip_locked") continue;
              if (options.onLocked === "nowait" || performance.now() >= deadline) {
                if (performance.now() >= deadline) this.observe("lockTimeouts");
                throw new LockUnavailableError("Record lock unavailable");
              }
              if (lease && BigInt(lease.priority) > BigInt(holder.priority)) {
                this.observe("deadlockPreventions");
                throw new DeadlockPreventionError("Deadlock prevented by Wait-Die");
              }
              wait = true;
              break;
            }
          }

          grants.push(resource);

          replacements.push({ resource, holder });
        }

        if (wait) {
          await new Promise<void>((resolve, reject) => {
            const done = () => {
              clearTimeout(timer);
              options.signal?.removeEventListener("abort", abort);
              resolve();
            };

            const abort = () => {
              clearTimeout(timer);
              options.signal?.removeEventListener("abort", abort);
              reject(options.signal?.reason);
            };

            const timer = setTimeout(
              done,
              Math.min(
                250,
                15 * 2 ** Math.min(attempt, 4) + Math.random() * 15,
                Math.max(1, deadline - performance.now()),
              ),
            );

            options.signal?.addEventListener("abort", abort, { once: true });

            if (options.signal?.aborted) abort();
          });

          continue;
        }

        if (identity && replacements.length === 0)
          return {
            identity,
            resources: grants,
            snapshot: {
              manifest: this.keys.physical.metadata.manifestFromControlHead(head),
              storageVersion: version,
            },
          };

        let fencingSequence = head.fencingSequence;

        if (!lease) {
          const ownerId = transactionId ?? randomUUID();

          if (await this.tables.lease(head.leaseRoot, ownerId))
            throw new Error("Physical transaction identity already used");

          fencingSequence = (BigInt(fencingSequence) + 1n).toString();

          lease = {
            ownerId,
            fencingToken: fencingSequence,
            priority: fencingSequence,
            expiresAt: Date.now() + 60000,
            state: "active",
            lockCount: 0,
          };
        }

        for (const { holder } of replacements)
          if (holder) {
            const previous = changed.get(holder.ownerId) ?? holder;

            if (previous.lockCount < 1) throw new Error("Corrupt lease lock count");
            changed.set(holder.ownerId, { ...previous, lockCount: previous.lockCount - 1 });
          }

        lease = { ...lease, lockCount: lease.lockCount + replacements.length };

        changed.set(lease.ownerId, lease);

        const leaseRoot = await this.tables.putLeases(head.leaseRoot, [...changed.values()]);
        const ownership = Object.freeze({
          ownerId: lease.ownerId,
          fencingToken: lease.fencingToken,
        });

        const lockRoot = await this.tables.putLocks(
          head.lockRoot,
          replacements.map((item) => item.resource),
          ownership,
        );

        const next = {
          ...head,
          controlRevision: randomUUID(),
          fencingSequence,
          lockRoot,
          leaseRoot,
        };

        this.pendingOwnershipValue = ownership;

        const confirmed = await this.publish(next, version, async (current) => {
          const observed = await this.tables.lease(current.leaseRoot, ownership.ownerId);
          if (
            observed?.state !== "active" ||
            observed.fencingToken !== ownership.fencingToken ||
            observed.expiresAt <= Date.now()
          )
            return false;

          for (const resource of grants) {
            const owned = await this.tables.lock(current.lockRoot, resource);
            if (
              owned?.ownerId !== ownership.ownerId ||
              owned.fencingToken !== ownership.fencingToken
            )
              return false;
          }

          return true;
        });

        if (confirmed) {
          const active = await this.tables.lease(confirmed.head.leaseRoot, ownership.ownerId);

          if (
            active?.state !== "active" ||
            active.fencingToken !== ownership.fencingToken ||
            active.expiresAt <= Date.now()
          )
            throw new LockOwnershipLostError("Lock acquisition ownership lost");

          for (const resource of grants) {
            const owned = await this.tables.lock(confirmed.head.lockRoot, resource);

            if (
              owned?.ownerId !== ownership.ownerId ||
              owned.fencingToken !== ownership.fencingToken
            )
              throw new LockOwnershipLostError("Lock acquisition ownership lost");
          }

          this.observe("acquiredLocks", replacements.length);

          if (!identity) this.observe("activeLeases");

          const revoked = [...changed.values()].filter((item) => item.state === "revoked").length;

          if (revoked) this.observe("leaseRevocations", revoked);

          return {
            identity: ownership,
            resources: grants,
            snapshot: {
              manifest: this.keys.physical.metadata.manifestFromControlHead(confirmed.head),
              storageVersion: confirmed.version,
            },
          };
        }

        this.pendingOwnershipValue = undefined;

        if (performance.now() >= deadline)
          throw new LockUnavailableError("Lock acquisition timeout");

        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(50, 2 ** Math.min(attempt, 5)) + Math.random() * 5),
        );
      }

      throw new Error("Control CAS retry limit exceeded");
    } finally {
      if (contended) this.observe("lockWaitMs", performance.now() - started);
    }
  }

  public async validate(head: AtomicControlHead, identity?: TransactionOwnership): Promise<void> {
    if (!identity) return;

    const lease = await this.tables.lease(head.leaseRoot, identity.ownerId);

    if (
      !lease ||
      lease.state !== "active" ||
      lease.fencingToken !== identity.fencingToken ||
      lease.expiresAt <= Date.now()
    ) {
      this.observe("fencingRejections");
      throw new LockOwnershipLostError("Transaction lease lost");
    }
  }

  public async checkWrite(
    head: AtomicControlHead,
    resource: string,
    identity?: TransactionOwnership,
  ): Promise<void> {
    const lock = await this.tables.lock(head.lockRoot, resource);

    if (!lock) return;

    const lease = await this.tables.lease(head.leaseRoot, lock.ownerId);

    if (!lease || lease.fencingToken !== lock.fencingToken)
      throw new Error("Corrupt lock ownership");

    if (
      lease.state === "active" &&
      (identity?.ownerId !== lock.ownerId || identity.fencingToken !== lock.fencingToken)
    ) {
      this.observe("recordConflicts");
      throw new TransactionConflictError();
    }
  }

  public async revoke(
    head: AtomicControlHead,
    identity: TransactionOwnership,
  ): Promise<AtomicControlHead> {
    await this.validate(head, identity);

    const lease = (await this.tables.lease(head.leaseRoot, identity.ownerId))!;

    return {
      ...head,
      controlRevision: randomUUID(),
      leaseRoot: await this.tables.putLease(head.leaseRoot, {
        ...lease,
        state: "revoked",
        outcome: "committed",
      }),
    };
  }

  public async renew(identity: TransactionOwnership): Promise<void> {
    for (let attempt = 0; attempt < 32; attempt++) {
      const { head, version } = await this.load();

      await this.validate(head, identity);

      const lease = (await this.tables.lease(head.leaseRoot, identity.ownerId))!;

      const renewed = { ...lease, expiresAt: Math.max(lease.expiresAt, Date.now() + 60000) };

      const next = {
        ...head,
        controlRevision: randomUUID(),
        leaseRoot: await this.tables.putLease(head.leaseRoot, renewed),
      };

      if (
        await this.publish(next, version, async (current) => {
          const observed = await this.tables.lease(current.leaseRoot, identity.ownerId);

          return (
            observed?.state === "active" &&
            observed.fencingToken === identity.fencingToken &&
            observed.expiresAt >= renewed.expiresAt
          );
        })
      ) {
        this.observe("leaseRenewals");
        return;
      }
    }

    throw new Error("Lease renewal control CAS limit exceeded");
  }

  public async rollback(identity: TransactionOwnership): Promise<void> {
    for (let attempt = 0; attempt < 32; attempt++) {
      const { head, version } = await this.load();
      const lease = await this.tables.lease(head.leaseRoot, identity.ownerId);

      if (lease?.state === "revoked") return;

      if (lease && lease.fencingToken !== identity.fencingToken)
        throw new Error("Rollback fencing mismatch");

      const terminal: OwnershipLease = {
        ...(lease ?? {
          ...identity,
          priority: identity.fencingToken,
          expiresAt: Date.now() + 60000,
          lockCount: 0,
        }),
        state: "revoked",
        outcome: "aborted",
      };

      const next = {
        ...head,
        controlRevision: randomUUID(),
        fencingSequence:
          BigInt(head.fencingSequence) < BigInt(identity.fencingToken)
            ? identity.fencingToken
            : head.fencingSequence,
        leaseRoot: await this.tables.putLease(head.leaseRoot, terminal),
      };

      if (
        await this.publish(next, version, async (current) => {
          const observed = await this.tables.lease(current.leaseRoot, identity.ownerId);
          return observed?.state === "revoked" && observed.fencingToken === identity.fencingToken;
        })
      ) {
        this.observe("leaseRevocations");
        return;
      }
    }

    throw new Error("Rollback control CAS limit exceeded");
  }

  public async cleanup(
    options: { limit?: number; afterLock?: string; afterLease?: string; signal?: AbortSignal } = {},
  ): Promise<{
    removedLocks: number;
    removedLeases: number;
    nextLock?: string;
    nextLease?: string;
  }> {
    const limit = options.limit ?? 128;

    for (let attempt = 0; attempt < 16; attempt++) {
      options.signal?.throwIfAborted();

      const { head, version } = await this.load();

      const lockEntries = await this.tables.entries(head.lockRoot, false, limit, options.afterLock);
      const leaseEntries = await this.tables.entries(
        head.leaseRoot,
        true,
        limit,
        options.afterLease,
      );

      const changed = new Map<string, OwnershipLease>();
      const removedLocks: string[] = [],
        removedLeases: string[] = [];

      for (const entry of lockEntries) {
        const lock = entry.value as OwnershipLock;

        const lease =
          changed.get(lock.ownerId) ?? (await this.tables.lease(head.leaseRoot, lock.ownerId));

        if (!lease || lease.fencingToken !== lock.fencingToken)
          throw new Error("Corrupt lock ownership");

        if (lease.state === "active") continue;

        removedLocks.push(entry.key);

        {
          if (lease.lockCount < 1) throw new Error("Corrupt lease lock count");
          changed.set(lease.ownerId, { ...lease, lockCount: lease.lockCount - 1 });
        }
      }

      const lockRoot = await this.tables.removeLocks(head.lockRoot, removedLocks);

      let leaseRoot = head.leaseRoot;

      for (const lease of changed.values())
        leaseRoot = await this.tables.putLease(leaseRoot, lease);

      for (const entry of leaseEntries) {
        const lease = changed.get(entry.key) ?? (entry.value as OwnershipLease);

        if (
          lease.state === "revoked" &&
          lease.expiresAt + 24 * 60 * 60_000 < Date.now() &&
          lease.lockCount === 0
        )
          removedLeases.push(entry.key);
      }

      const outcomes = new OutcomeTable(this.storage, this.keys, this.resources);

      let outcomeRoot = head.outcomeRoot;

      try {
        if (removedLeases.length) {
          const removed = new Set(removedLeases);

          outcomeRoot = await outcomes.recordMany(
            outcomeRoot,
            leaseEntries
              .filter((entry) => removed.has(entry.key))
              .map((entry) => {
                const lease = entry.value as OwnershipLease;

                if (!lease.outcome)
                  throw new Error("Cannot discard lease without terminal outcome evidence");

                return {
                  id: entry.key,
                  status:
                    lease.outcome == "committed"
                      ? ("committed" as const)
                      : ("not_committed" as const),
                };
              }),
          );
        }
      } finally {
        outcomes.dispose();
      }

      leaseRoot = await this.tables.removeLeases(leaseRoot, removedLeases);

      const result = {
        removedLocks: removedLocks.length,
        removedLeases: removedLeases.length,
        ...(lockEntries.length === limit ? { nextLock: lockEntries.at(-1)!.key } : {}),
        ...(leaseEntries.length === limit ? { nextLease: leaseEntries.at(-1)!.key } : {}),
      };

      if (!removedLocks.length && !removedLeases.length) return result;

      if (
        await this.publish(
          { ...head, controlRevision: randomUUID(), lockRoot, leaseRoot, outcomeRoot },
          version,
        )
      )
        return result;
    }

    throw new Error("Ownership cleanup CAS limit exceeded");
  }

  public dispose(): void {
    this.tables.dispose();
  }
}
