import { publishControlHead } from "./publish-control-head.js";

import { OutcomeTable } from "../recovery/outcome-table.js";
import { normalizeColumnValue, jsonValuesEqual } from "../generation/generated-value.js";
import type { BPlusTreeNodeIO } from "../indexes/bptree/bptree-node.js";
import {
  estimateBytes,
  type ResourceScope,
  type ResourceReservation,
} from "../resources/resource-manager.js";
import type { PendingWrite } from "../transactions/transaction.js";
import { randomUUID, createHash } from "node:crypto";
import { BPlusTree } from "../indexes/bptree/bptree.js";
import { BPlusTreeNodeStore } from "../indexes/bptree/bptree-node-store.js";
import { BPlusTreeNodeCache } from "../indexes/bptree/bptree-node-cache.js";
import { BPlusTreeValidator } from "../indexes/bptree/bptree-validator.js";
import { RecordLockManager } from "../concurrency/record-lock-manager.js";
import { parseRecordKey } from "../catalog/collection-schema-model.js";
import type { CollectionDefinition } from "../catalog/collection-schema-model.js";
import { type AtomicControlHead } from "./metadata-models.js";
import { primaryColumn, primaryType } from "../catalog/collection-schema-model.js";
import { PreparedWrites } from "../resources/prepared-writes.js";
import { coordinateCommit } from "../gc/storage-coordination.js";
import { QueryContext } from "../query/context/query-context.js";
import { recordKey, validateDocument } from "../catalog/collection-schema-model.js";
import { encryptedFields, storedSchema } from "../security/encrypted-document.js";

import type { StorageDriver } from "@duraxis/storage";

import { emptyManifest, type Manifest } from "./metadata-models.js";

import { Transaction } from "../transactions/transaction.js";
import { TransactionConflictError } from "../errors/transaction-conflict.error.js";
import { CommitOutcomeUnknownError } from "../errors/commit-outcome-unknown.error.js";
import type { PhysicalStorageContext } from "../physical/contracts/physical-storage-context.js";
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
    private readonly keys: PhysicalStorageContext,
    private readonly coordinationStorage = storage,
    nodes?: BPlusTreeNodeIO,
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

                control = current
                  ? this.keys.physical.metadata.decodeControlHead(current.data)
                  : undefined;
                await transaction.validateRebase({
                  manifest: current
                    ? this.keys.physical.metadata.decodeManifest(current.data)
                    : emptyManifest(),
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

    if (
      prepared.writes.size == 0 &&
      prepared.schemaChanges.size == 0 &&
      !transaction.ownership &&
      !prepared.physicalReorganization &&
      !prepared.physicalRecordPolicies?.size
    ) {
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
        !prepared.physicalReorganization &&
        !prepared.physicalRecordPolicies?.size &&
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
      const staged = new PreparedWrites(cache.scope, transaction.limits, prepared.writes, (data) =>
        this.keys.physical.records.logicalBytes(data),
      );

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
              {
                limits: transaction.limits,
                resources: transaction.resources,
                signal: transaction.signal,
              },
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

        const plan = this.keys.physical.records.planWrite(
          operation.data,
          parseRecordKey(key) !== null,
        );
        const digest = plan.cacheKey;
        const cached = cache.objects.get(key);

        let ref = cached?.digest === digest ? cached.reference : undefined;

        if (!ref) {
          const buffer =
            plan.workingBytes === undefined
              ? undefined
              : transaction.resources.reserve({ workingBytes: plan.workingBytes });

          try {
            const data = plan.encode();
            ref = plan.reference(data);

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

      let primaryRoot = await this.primary.prepare(prepared.snapshot.manifest.primaryRoot, changes);

      let indexRoots = await this.secondary.prepare(
        prepared.snapshot.manifest,
        primaryRoot,
        writes,
        catalog,
        cache.scope,
        transaction.limits,
      );

      if (prepared.physicalReorganization) {
        const request = prepared.physicalReorganization;

        const policy = {
          ...request.policy,
          maxKeys: request.policy.maxKeys!,
          maxNodeBytes: request.policy.maxNodeBytes!,
        };

        const indexes = this.keys.physical.indexes.withPolicy?.(policy);

        if (!indexes) throw new Error("This physical engine does not support index reorganization");

        const source = request.index === "primary" ? primaryRoot : indexRoots.get(request.index);

        if (source === undefined) throw new Error("Unknown physical index");

        let stagedBytes = 0;

        const boundedStorage = new Proxy(this.storage, {
          get(target, property) {
            const value = Reflect.get(target, property, target);

            if (property === "put")
              return (
                key: string,
                data: Uint8Array,
                options: Parameters<StorageDriver["put"]>[2],
              ) => {
                stagedBytes += data.length;

                if (stagedBytes > request.maxBytes)
                  throw new Error("Physical index reorganization staged-byte budget exceeded");

                return target.put(key, data, options);
              };

            return typeof value === "function" ? value.bind(target) : value;
          },
        });

        const maxWorkingBytes =
            request.maxWorkingBytes ?? transaction.limits.maxTransactionWorkingBytes,
          inspection = transaction.resources.child({ workingBytes: maxWorkingBytes }),
          nodes = new BPlusTreeNodeCache(
            new BPlusTreeNodeStore(boundedStorage, this.keys),
            256,
            maxWorkingBytes,
            inspection,
            this.keys.physical.indexes,
          ),
          input = new BPlusTree(nodes, undefined, this.keys.physical.indexes),
          output = new BPlusTree(nodes, undefined, indexes);

        let root: string | null = null,
          entries = 0,
          bytes = 0;

        const expected = createHash("sha256"),
          actual = createHash("sha256");

        const hash = (
          digest: ReturnType<typeof createHash>,
          key: Uint8Array,
          value: Uint8Array,
        ) => {
          const header = Buffer.alloc(8);

          header.writeUInt32LE(key.length);
          header.writeUInt32LE(value.length, 4);
          digest.update(header).update(key).update(value);
        };

        let batch: import("../indexes/bptree/bptree-node.js").BatchOperation[] = [];

        const reservation = inspection.reserve({});

        try {
          const maxNodes = request.maxEntries * 2 + 129;
          for await (const entry of input.scan(source, {
            signal: transaction.signal,
            maxNodes,
          })) {
            bytes += entry.key.length + entry.value.length;

            if (++entries > request.maxEntries || bytes > request.maxBytes)
              throw new Error("Physical index reorganization budget exceeded");

            hash(expected, entry.key, entry.value);

            batch.push({ type: "put", ...entry });

            const workingBytes = batch.reduce(
              (sum, op) => sum + op.key.length + (op.type === "put" ? op.value.length : 0) + 128,
              0,
            );
            if (workingBytes > maxWorkingBytes)
              throw new Error("Physical index reorganization working-set budget exceeded");
            reservation.resize({ workingBytes });

            if (batch.length === 64) {
              root = await output.batch(root, batch);
              batch = [];
              reservation.resize({});
            }
          }

          if (batch.length) root = await output.batch(root, batch);

          reservation.resize({});
          nodes.clear();
          const validation = await new BPlusTreeValidator(
            new BPlusTreeNodeStore(boundedStorage, this.keys),
            undefined,
            undefined,
            indexes,
          ).validate(
            root,
            {
              signal: transaction.signal,
              maxReferences: maxNodes,
              maxReads: maxNodes,
              maxReadBytes: Math.min(Number.MAX_SAFE_INTEGER, maxWorkingBytes * 16),
              maxWorkingBytes,
            },
            inspection,
          );

          if (!validation.valid || validation.entryCount !== entries)
            throw new Error("Reorganized index failed physical validation");

          for await (const entry of output.scan(root, { signal: transaction.signal, maxNodes }))
            hash(actual, entry.key, entry.value);

          if (expected.digest("hex") !== actual.digest("hex"))
            throw new Error("Reorganized index contents differ");
        } finally {
          reservation.release();
          nodes.dispose();
          inspection.close();
        }

        if (request.index === "primary") primaryRoot = root;
        else {
          indexRoots = new Map(indexRoots);
          indexRoots.set(request.index, root);
        }
      }

      const commitBytes = this.keys.physical.metadata.encodeCommitRecord({
        format: 1,
        transactionId,
        previous: prepared.snapshot.manifest.commitHead,
      });

      const commitKey = this.keys.physical.references.commitKey(transactionId, commitBytes);

      const record = await this.storage.put(commitKey, commitBytes, {
        condition: { type: "if-absent" },
      });

      if (!record.success) {
        const existing = await this.storage.get(commitKey);

        if (!existing || Buffer.compare(existing.data, commitBytes) !== 0)
          throw new Error("Unexpected commit record collision");
      }

      const physicalMaintenance = new Map(prepared.snapshot.manifest.physicalMaintenance);

      for (const [name, schema] of prepared.schemaChanges) {
        const recreated = prepared.recreatedCollections?.has(name);

        if (!schema || recreated) physicalMaintenance.delete(`record-layout:${name}`);

        for (const index of prepared.snapshot.manifest.catalog.get(name)?.indexes ?? []) {
          const id = `${name}/${index.name}`;
          if (!indexRoots.has(id) || recreated) physicalMaintenance.delete(id);
        }
      }

      if (prepared.physicalReorganization)
        physicalMaintenance.set(
          prepared.physicalReorganization.index,
          prepared.physicalReorganization.at,
        );

      for (const name of prepared.physicalRecordPolicies?.keys() ?? [])
        physicalMaintenance.set(`record-layout:${name}`, Date.now());

      const manifest: Manifest = {
        ...(physicalMaintenance.size ? { physicalMaintenance } : {}),
        ...(prepared.snapshot.manifest.physicalCodecIdentity
          ? { physicalCodecIdentity: prepared.snapshot.manifest.physicalCodecIdentity }
          : {}),
        ...(this.keys.physical.prepareLayouts
          ? await this.keys.physical.prepareLayouts(
              prepared.snapshot.manifest,
              new Map([
                ...prepared.schemaChanges,
                ...[...(prepared.physicalRecordPolicies?.keys() ?? [])].map(
                  (name) => [name, catalog.get(name)!] as const,
                ),
              ]),
              prepared.recreatedCollections,
              transaction.signal,
              transactionId,
              prepared.physicalRecordPolicies,
              transaction.resources,
            )
          : {}),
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
    const dataHead = this.keys.physical.metadata.decodeControlHead(
      this.keys.physical.metadata.encodeManifest(manifest),
    );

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
