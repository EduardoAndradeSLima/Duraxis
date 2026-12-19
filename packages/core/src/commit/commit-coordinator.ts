import { publishControlHead } from "./publish-control-head.js";
import { encodeSegmentedRecord, MAX_RECORD_DIRECTORY_BYTES } from "../catalog/segmented-record.js";
import { OutcomeTable } from "../recovery/outcome-table.js";
import { normalizeColumnValue, jsonValuesEqual } from "../generation/generated-value.js";
import type { BPlusTreeNodeIO } from "../indexes/bptree/bptree-node.js";
import { sha256 } from "../integrity/integrity.js";
import {
  estimateBytes,
  type ResourceScope,
  type ResourceReservation,
} from "../resources/resource-manager.js";
import type { PendingWrite } from "../transactions/transaction.js";
import { randomUUID } from "node:crypto";
import { RecordLockManager } from "../concurrency/record-lock-manager.js";
import { parseRecordKey } from "../catalog/collection-schema.js";
import type { CollectionDefinition } from "../catalog/collection-schema.js";
import { decodeControlHead, type AtomicControlHead } from "./manifest.js";
import { primaryColumn, primaryType } from "../catalog/collection-schema.js";
import { PreparedWrites } from "../resources/prepared-writes.js";
import { coordinateCommit } from "../gc/storage-coordination.js";
import { QueryContext } from "../query/context/query-context.js";
import { recordKey, validateDocument } from "../catalog/collection-schema.js";
import { encryptedFields, storedSchema } from "../security/encrypted-document.js";

import type { StorageDriver } from "@duraxis/storage";

import { decodeManifest, emptyManifest, encodeManifest, type Manifest } from "./manifest.js";

import { encodeCommitRecord } from "./commit-record.js";
import { Transaction } from "../transactions/transaction.js";
import { TransactionConflictError } from "../errors/transaction-conflict.error.js";
import { CommitOutcomeUnknownError } from "../errors/commit-outcome-unknown.error.js";
import { StorageKeyManager } from "../security/storage-key-manager.js";
import { PrimaryIndex } from "../indexes/primary/primary-index.js";
import { SecondaryIndexManager } from "../indexes/secondary/secondary-index-manager.js";
import { ForeignKeyManager } from "../relations/foreign-key-manager.js";

class PublicationContention extends Error {}
interface PreparationCache {
  scope?: ResourceScope;
  candidate?: {
    generation: string;
    manifest: Manifest;
    writes: ReadonlyMap<string, PendingWrite>;
    changedCollections: readonly string[];
  };
  objects: Map<string, { digest: string; reference: string }>;
  reservation: ResourceReservation;
  objectBytes: number;
}

export class CommitCoordinator {
  private readonly primary: PrimaryIndex;
  private readonly secondary: SecondaryIndexManager;
  private readonly foreignKeys: ForeignKeyManager;

  public constructor(
    private readonly storage: StorageDriver,
    private readonly keys = new StorageKeyManager(),
    private readonly coordinationStorage = storage,
    nodes?: BPlusTreeNodeIO,
    private readonly recordFormat: "json" | "segmented" = "json",
  ) {
    this.primary = new PrimaryIndex(storage, keys, nodes);
    this.secondary = new SecondaryIndexManager(storage, keys, nodes);
    this.foreignKeys = new ForeignKeyManager(storage, keys, nodes);
  }

  public async commit(transaction: Transaction): Promise<
    | {
        baseGeneration: string;
        generation: string;
        writes: ReadonlyMap<string, PendingWrite>;
        catalog: ReadonlyMap<string, CollectionDefinition>;
        changedCollections: readonly string[];
      }
    | undefined
  > {
    await transaction.prepareSequencesForCommit();
    const admission = transaction.resources.reserve({ queuedOperations: 1 });
    const cache: PreparationCache = {
      objects: new Map(),
      objectBytes: 0,
      reservation: transaction.resources.reserve({}),
    };

    try {
      return await coordinateCommit(
        this.coordinationStorage,
        transaction.limits.maxQueuedOperations,
        async () => {
          for (let attempt = 0; attempt < 8; attempt++) {
            try {
              let control: AtomicControlHead | undefined;
              if (transaction.hasChanges || transaction.ownership) {
                const current = await this.storage.get(this.keys.manifestKey);

                control = current ? decodeControlHead(current.data, this.keys) : undefined;
                await transaction.validateRebase({
                  manifest: current ? decodeManifest(current.data, this.keys) : emptyManifest(),
                  storageVersion: current?.version ?? null,
                });
              }

              await this.publish(transaction, control, cache);

              return cache.candidate
                ? {
                    baseGeneration: cache.candidate.generation,
                    generation: cache.candidate.manifest.transactionId,
                    writes: cache.candidate.writes,
                    catalog: cache.candidate.manifest.catalog,
                    changedCollections: cache.candidate.changedCollections,
                  }
                : undefined;
            } catch (error) {
              if (!(error instanceof PublicationContention)) throw error;
              if (attempt === 7) throw new TransactionConflictError();
              transaction.signal.throwIfAborted();
              await new Promise((resolve) =>
                setTimeout(resolve, Math.min(50, 2 ** attempt) + Math.random() * 5),
              );
            }
          }
        },
      );
    } finally {
      cache.scope?.close();
      cache.reservation.release();
      admission.release();
    }
  }

  private async publish(
    transaction: Transaction,
    control: AtomicControlHead | undefined,
    cache: PreparationCache,
  ): Promise<void> {
    const prepared = transaction.prepareForCommit();

    if (prepared.writes.size == 0 && prepared.schemaChanges.size == 0 && !transaction.ownership) {
      transaction.markCommitted();
      return;
    }

    const locks = new RecordLockManager(
      this.storage,
      this.keys,
      undefined,
      transaction.resources,
      (metric, amount) => transaction.recordConcurrencyEvent(metric, amount),
    );

    try {
      if (
        !prepared.writes.size &&
        !prepared.schemaChanges.size &&
        transaction.ownership &&
        control
      ) {
        const next = await locks.revoke(control, transaction.ownership);

        await this.publishControl(transaction, prepared.snapshot.storageVersion, next);

        return;
      }

      if (cache.candidate?.generation === prepared.snapshot.manifest.transactionId) {
        await this.validateOwnership(
          transaction,
          control,
          prepared.schemaChanges.size,
          cache.candidate.writes,
          locks,
        );

        await this.publishManifest(
          transaction,
          cache.candidate.manifest,
          control,
          prepared.snapshot.storageVersion,
          locks,
        );

        return;
      }

      cache.scope?.close();
      cache.candidate = undefined;
      cache.scope = transaction.resources.child({});

      const transactionId = transaction.id;

      const catalog = new Map(prepared.snapshot.manifest.catalog);
      const staged = new PreparedWrites(cache.scope, transaction.limits, prepared.writes);

      for (const [name, schema] of prepared.schemaChanges) {
        if (schema == null) catalog.delete(name);
        else catalog.set(name, schema);

        const previous = prepared.snapshot.manifest.catalog.get(name);

        const requiresValidation =
          schema == null ||
          !previous ||
          !jsonValuesEqual(previous.fields, schema.fields) ||
          previous.allowAdditionalFields != schema.allowAdditionalFields ||
          !jsonValuesEqual(previous.foreignKeys, schema.foreignKeys);

        if (!requiresValidation) continue;

        const scanCatalog = new Map(catalog);

        const definition = schema ?? previous;
        if (!definition) throw new Error(`Unknown collection: ${name}`);
        const stored = storedSchema(definition);
        const introduced =
          previous && schema
            ? encryptedFields(schema).filter(([field]) => !previous.fields?.[field]?.encrypted)
            : [];
        scanCatalog.set(name, stored);

        const context = new QueryContext(this.storage, prepared.snapshot, this.keys, {
          writes: staged,
          catalog: scanCatalog,
          resources: transaction.resources,
          limits: transaction.limits,
        });

        try {
          for await (const row of context.scanCollection(name)) {
            if (schema == null) staged.set(recordKey(name, row.id), { type: "delete" });
            else {
              for (const [field] of introduced)
                if (Object.hasOwn(row.document, field))
                  throw new Error(
                    `Cannot enable encryption on populated field ${name}.${field}. ` +
                      "Existing plaintext requires a migration. For a new field, commit the schema change before writing values in a separate transaction.",
                  );
              if (
                previous &&
                (primaryType(previous) !== primaryType(schema) ||
                  primaryColumn(previous)[0] !== primaryColumn(schema)[0])
              )
                throw new Error("Cannot change the primary column of a populated collection");

              const validation = transaction.resources.reserve({
                workingBytes:
                  estimateBytes(
                    row.document,
                    transaction.limits.maxTransactionWorkingBytes,
                    transaction.limits.maxDocumentDepth,
                  ) * 4,
              });

              try {
                normalizeColumnValue(primaryColumn(schema)[1], row.id, transaction.limits);
                validateDocument(stored, row.document, transaction.limits);
              } finally {
                validation.release();
              }
            }
          }
        } finally {
          context.close();
        }
      }

      const writes = await this.foreignKeys.prepare(
        prepared.snapshot,
        staged,
        catalog,
        staged,
        () => transaction.captureTimestamp(),
        {
          requireIndex: transaction.requiresIndexedMutations,
          resources: cache.scope,
          maxCandidates: transaction.limits.maxSelectionCandidates,
          limits: transaction.limits,
          signal: transaction.signal,
        },
      );

      for (const [name, schema] of prepared.schemaChanges) {
        if (!schema?.foreignKeys?.length) continue;

        const context = new QueryContext(this.storage, prepared.snapshot, this.keys, {
          writes,
          catalog,
          resources: transaction.resources,
          limits: transaction.limits,
        });

        try {
          for await (const row of context.scanCollection(name))
            await this.foreignKeys.validateReferences(
              prepared.snapshot,
              writes,
              schema,
              row.document,
            );
        } finally {
          context.close();
        }
      }

      await this.validateOwnership(
        transaction,
        control,
        prepared.schemaChanges.size,
        writes,
        locks,
      );

      for (const [key, value] of writes) if (!staged.has(key)) staged.set(key, value);
      const changes = new Map<string, string | null>();

      for (const [key, operation] of writes) {
        if (operation.type == "delete") {
          changes.set(key, null);
          continue;
        }

        const segmented = this.recordFormat === "segmented" && parseRecordKey(key) !== null;

        const digest = `${segmented ? "segmented" : "json"}:${sha256(operation.data)}`;
        const cached = cache.objects.get(key);

        let ref = cached?.digest === digest ? cached.reference : undefined;

        if (!ref) {
          const buffer = segmented
            ? transaction.resources.reserve({
                workingBytes: operation.data.byteLength * 8 + MAX_RECORD_DIRECTORY_BYTES * 4,
              })
            : undefined;

          try {
            const data = segmented ? encodeSegmentedRecord(operation.data) : operation.data;
            buffer?.resize({ workingBytes: data.byteLength * 2 });
            ref = this.keys.objectKey(data, segmented);

            const written = await this.storage.put(ref, data, {
              condition: { type: "if-absent" },
            });

            if (!written.success) throw new Error("Unexpected immutable object key collision");
          } finally {
            buffer?.release();
          }
          if (!cache.objects.has(key)) {
            cache.reservation.resize({ workingBytes: cache.objectBytes + key.length * 2 + 512 });
            cache.objectBytes += key.length * 2 + 512;
          }

          cache.objects.set(key, { digest, reference: ref });
        }

        changes.set(key, ref);
      }

      const primaryRoot = await this.primary.prepare(
        prepared.snapshot.manifest.primaryRoot,
        changes,
      );

      const indexRoots = await this.secondary.prepare(
        prepared.snapshot.manifest,
        primaryRoot,
        writes,
        catalog,
        cache.scope,
      );

      const commitBytes = encodeCommitRecord({
        format: 1,
        transactionId,
        previous: prepared.snapshot.manifest.commitHead,
      });

      const commitKey = this.keys.commitKey(transactionId, commitBytes);

      const record = await this.storage.put(commitKey, commitBytes, {
        condition: { type: "if-absent" },
      });

      if (!record.success) {
        const existing = await this.storage.get(commitKey);

        if (!existing || Buffer.compare(existing.data, commitBytes) !== 0)
          throw new Error("Unexpected commit record collision");
      }

      const manifest: Manifest = {
        format: 1,
        transactionId,
        commitHead: commitKey,
        primaryRoot,
        indexRoots,
        catalog,
      };

      cache.candidate = {
        generation: prepared.snapshot.manifest.transactionId,
        manifest,
        writes,
        changedCollections: [...prepared.schemaChanges.keys()],
      };

      await this.publishManifest(
        transaction,
        manifest,
        control,
        prepared.snapshot.storageVersion,
        locks,
      );
    } finally {
      locks.dispose();
    }
  }

  private async validateOwnership(
    transaction: Transaction,
    control: AtomicControlHead | undefined,
    schemaChanges: number,
    writes: ReadonlyMap<string, PendingWrite>,
    locks: RecordLockManager,
  ): Promise<void> {
    if (control) {
      if (transaction.ownership && transaction.ownership.ownerId !== transaction.id)
        throw new Error("Transaction fencing identity mismatch");

      await locks.validate(control, transaction.ownership);

      if (
        schemaChanges &&
        control.leaseRoot !== null &&
        (await locks.tables.hasActiveLease(control.leaseRoot))
      )
        throw new Error("Schema changes require ownership maintenance");

      for (const key of writes.keys()) {
        const record = parseRecordKey(key);

        if (record)
          await locks.checkWrite(
            control,
            locks.tables.resource(record.collection, record.id),
            transaction.ownership,
          );
      }
    }
  }

  private async publishManifest(
    transaction: Transaction,
    manifest: Manifest,
    control: AtomicControlHead | undefined,
    expectedVersion: string | null,
    locks: RecordLockManager,
  ): Promise<void> {
    const dataHead = decodeControlHead(encodeManifest(manifest, this.keys), this.keys);

    let nextControl = control
      ? {
          ...control,
          controlRevision: randomUUID(),
          manifest: dataHead.manifest,
          dataGeneration: dataHead.dataGeneration,
        }
      : dataHead;

    if (transaction.ownership) nextControl = await locks.revoke(nextControl, transaction.ownership);

    await this.publishControl(transaction, expectedVersion, nextControl);
  }

  private async publishControl(
    transaction: Transaction,
    expectedVersion: string | null,
    head: AtomicControlHead,
  ): Promise<void> {
    const transactionId = transaction.id;

    const outcomes = new OutcomeTable(this.storage, this.keys, transaction.resources);

    try {
      head = {
        ...head,
        outcomeRoot: await outcomes.record(head.outcomeRoot, transactionId),
      };
    } finally {
      outcomes.dispose();
    }

    transaction.beginPublication();

    let result: Awaited<ReturnType<StorageDriver["put"]>>;

    try {
      result = await publishControlHead(this.storage, this.keys, head, expectedVersion);
    } catch (cause) {
      transaction.recordConcurrencyEvent("unknownCommitOutcomes");
      transaction.markUnknown();

      throw new CommitOutcomeUnknownError(transactionId, cause);
    }

    if (!result.success) {
      transaction.recordConcurrencyEvent("controlCasConflicts");
      transaction.rejectPublication(true);
      throw new PublicationContention();
    }

    if (transaction.ownership) transaction.recordConcurrencyEvent("leaseRevocations");

    transaction.markCommitted();
  }
}
