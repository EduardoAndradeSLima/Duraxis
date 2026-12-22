import { validatePredicateComplexity } from "../query/validation/query-validator.js";
import { types } from "node:util";
import {
  snapshotDocumentInput,
  jsonValuesEqual,
  cloneJsonValue,
  inspectJsonValue,
  normalizeColumnValue,
} from "../generation/generated-value.js";
import type { MutationMetrics } from "./mutation-metrics.js";
import type { LockOptions } from "../concurrency/record-lock-manager.js";
import { iterateBatch } from "./mutation-batch.js";
import { RuleBasedPlanner } from "../query/planner/rule-based-planner.js";
import { PlanCompiler } from "../query/planner/plan-compiler.js";
import { QueryExecutor } from "../query/executor/query-executor.js";
import { PrimaryKeyCodec } from "../generation/primary-key.js";
import { primaryType } from "../catalog/collection-schema-model.js";
import { evaluatePredicate } from "../query/executor/predicate.js";
import { primaryIdentity, type PrimaryKeyValue } from "../generation/primary-key.js";
import { estimateBytes, ResourceExhaustedError } from "../resources/resource-manager.js";
import type { DocumentRecord } from "../catalog/collection-schema-model.js";
import type { QueryPredicate } from "../query/model/query.js";
import type { QueryRow } from "../query/executor/predicate.js";
import type { Transaction } from "../transactions/transaction.js";
import { visibleDocument } from "../security/encrypted-document.js";
import { TransactionConcurrency } from "../concurrency/record-lock-manager.js";
import { IndexRequiredError } from "../query/planner/access-policy.js";
import {
  DuplicateMutationTargetError,
  MultipleRecordsFoundError,
  type BatchInput,
  type BatchUpdate,
  type RecordSelector,
  type MutationOptions,
  type MutationResult,
} from "./mutation.types.js";

export interface MutationHost {
  readonly assertActive: () => void;
  readonly observePredicate: () => void;
  readonly observe: (metric: keyof MutationMetrics, amount?: number) => void;
  readonly lockRecords: (
    ids: readonly PrimaryKeyValue[],
    options: LockOptions,
  ) => Promise<readonly PrimaryKeyValue[]>;
  readonly transaction: Transaction;
  readonly read: (id: PrimaryKeyValue) => Promise<DocumentRecord | null>;
  readonly write: (
    id: PrimaryKeyValue,
    changes: DocumentRecord,
    previous: DocumentRecord,
  ) => Promise<QueryRow>;
  readonly remove: (id: PrimaryKeyValue) => void;
  readonly prepareRelations: (options: MutationOptions) => Promise<void>;
}

export async function executeMutation(
  host: MutationHost,
  collection: string,
  input: BatchInput<RecordSelector | BatchUpdate>,
  update: boolean,
  options: MutationOptions,
  many = false,
  deduplicate = false,
): Promise<MutationResult> {
  const tx = host.transaction;

  const operationDepth = Math.max(
    tx.limits.maxDocumentDepth + 4,
    tx.limits.maxPredicateDepth * 2 + 8,
  );

  const signal = AbortSignal.any([
    tx.signal,
    ...(options.signal ? [options.signal] : []),
    ...(options.lock?.signal ? [options.lock.signal] : []),
  ]);
  const selection = tx.createQueryContext("require-index", false);
  const planner = new RuleBasedPlanner(),
    compiler = new PlanCompiler();

  const executor = new QueryExecutor();
  const inputIds = new Set<string>();
  const fields = new Set<string>();
  const cancel = () => selection.cancel(signal.reason);
  signal.addEventListener("abort", cancel, { once: true });

  const started = performance.now();

  host.observe(update ? "updateOperations" : "deleteOperations");

  const memory = tx.resources.reserve({});

  const targets = new Map<
    string,
    { id: PrimaryKeyValue; changes?: DocumentRecord; predicate: QueryPredicate }
  >();

  const seen = new Set<string>();

  const ids: PrimaryKeyValue[] = [];
  const entities: QueryRow[] = [];

  const resultMemory = tx.createMaterializationBudget<QueryRow | PrimaryKeyValue>();

  let bytes = 0,
    inputs = 0,
    missingCount = 0,
    matchedCount = 0,
    modifiedCount = 0,
    deletedCount = 0,
    skippedCount = 0;

  const check = () => {
    host.assertActive();
    signal.throwIfAborted();
  };

  try {
    if (
      options.maxAffectedRows !== undefined &&
      (!Number.isSafeInteger(options.maxAffectedRows) || options.maxAffectedRows < 0)
    )
      throw new RangeError("Invalid maxAffectedRows");

    if (options.returning && !["none", "ids", "entities"].includes(options.returning))
      throw new Error("Invalid mutation returning mode");

    for await (const operation of iterateBatch(input, signal)) {
      check();

      host.observe("batchInputOperations");

      if (++inputs > tx.limits.maxPendingWrites)
        throw new ResourceExhaustedError("batchInputOperations", tx.limits.maxPendingWrites);

      if (
        !operation ||
        typeof operation !== "object" ||
        types.isProxy(operation) ||
        (Object.getPrototypeOf(operation) !== Object.prototype &&
          Object.getPrototypeOf(operation) !== null) ||
        Object.hasOwn(operation, "id") === Object.hasOwn(operation, "where")
      )
        throw new TypeError("Exactly one of id or where is required");

      if (
        Object.values(Object.getOwnPropertyDescriptors(operation)).some(
          (descriptor) => !("value" in descriptor),
        )
      )
        throw new TypeError("Mutation accessors are not supported");

      const inputMemory = tx.resources.reserve({
        workingBytes:
          estimateBytes(operation, tx.limits.maxTransactionWorkingBytes, operationDepth) * 2,
      });

      try {
        let capturedWhere: QueryPredicate | undefined;

        if (operation.where !== undefined) {
          estimateBytes(
            operation.where,
            tx.limits.maxTransactionWorkingBytes,
            tx.limits.maxPredicateDepth * 2 + 4,
            (item) => {
              if (item === undefined) return;
              if (types.isDate(item)) {
                normalizeColumnValue({ type: "date" }, item, tx.limits);
                return;
              }
              inspectJsonValue(item, true);
            },
          );

          validatePredicateComplexity(
            { collection, where: operation.where },
            tx.limits.maxPredicateDepth,
            tx.limits.maxPredicateNodes,
          );

          capturedWhere = cloneJsonValue(operation.where);
        }

        if (
          operation.where !== undefined &&
          !(
            operation.where.type === "comparison" &&
            operation.where.field === "$id" &&
            operation.where.operator === "eq"
          )
        )
          host.observePredicate();

        if (deduplicate && operation.id !== undefined) {
          const key = primaryIdentity(
            PrimaryKeyCodec.normalize(
              primaryType(selection.catalog.get(collection)!),
              operation.id,
            ),
          );
          if (inputIds.has(key)) continue;
          bytes += key.length * 2 + 64;
          memory.resize({ workingBytes: bytes });
          inputIds.add(key);
        }

        const predicate: QueryPredicate =
          operation.where !== undefined
            ? capturedWhere!
            : {
                type: "comparison",
                field: "$id",
                operator: "eq",
                value: PrimaryKeyCodec.normalize(
                  primaryType(selection.catalog.get(collection)!),
                  operation.id,
                ),
              };

        if (
          !predicate ||
          ((predicate.type === "and" || predicate.type === "or") && !predicate.predicates.length)
        )
          throw new IndexRequiredError(collection, "empty predicate");

        if (
          Object.values(Object.getOwnPropertyDescriptors(operation)).some(
            (descriptor) => !("value" in descriptor),
          )
        )
          throw new TypeError("Mutation accessors are not supported");

        const rawChanges = update && "changes" in operation ? operation.changes : undefined;

        if (
          rawChanges &&
          Object.values(Object.getOwnPropertyDescriptors(rawChanges)).some(
            (descriptor) => !("value" in descriptor),
          )
        )
          throw new TypeError("Document accessors are not supported");

        const collectFields = (predicate: QueryPredicate): void => {
          if ("field" in predicate) fields.add(predicate.field);

          if (predicate.type === "and" || predicate.type === "or")
            for (const child of predicate.predicates) collectFields(child);

          if (predicate.type === "not") collectFields(predicate.predicate);
        };

        const changes =
          rawChanges === undefined ? undefined : snapshotDocumentInput(rawChanges, tx.limits);

        if (update && (!changes || typeof changes !== "object" || Array.isArray(changes)))
          throw new TypeError("Mutation changes must be an object");

        let matches = 0;

        const query = {
          collection,
          where: predicate,
          accessPolicy: "require-index" as const,
          ...(!many ? { limit: 2 } : {}),
        };

        let plan: ReturnType<RuleBasedPlanner["plan"]>;

        try {
          plan = planner.plan(query, selection.catalog, selection.limits);
        } catch (error) {
          if (error instanceof IndexRequiredError) collectFields(predicate);
          throw error;
        }

        collectFields(predicate);

        const source = compiler.compile(plan, selection.catalog);

        for await (const row of executor.execute(selection, query, source)) {
          check();

          if (++matches > 1 && !many) throw new MultipleRecordsFoundError(collection);

          const key = primaryIdentity(row.id);

          if (seen.has(key)) {
            if (deduplicate) continue;
            throw new DuplicateMutationTargetError();
          }

          bytes +=
            estimateBytes(
              { id: row.id, changes, predicate },
              tx.limits.maxTransactionWorkingBytes,
              operationDepth,
            ) +
            key.length * 2 +
            256;

          memory.resize({ workingBytes: bytes });

          seen.add(key);

          targets.set(key, { id: row.id, changes, predicate });

          if (targets.size > tx.limits.maxSelectionCandidates)
            throw new ResourceExhaustedError(
              "selectionCandidates",
              tx.limits.maxSelectionCandidates,
            );

          if (options.maxAffectedRows !== undefined && targets.size > options.maxAffectedRows)
            throw new ResourceExhaustedError("maxAffectedRows", options.maxAffectedRows);
        }

        if (!matches) missingCount++;
      } finally {
        inputMemory.release();
      }
    }

    const schema = selection.catalog.get(collection)!;

    selection.close();

    const ordered = [...targets].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const skipped = new Set<string>();

    if (options.lock || tx.concurrency === TransactionConcurrency.PESSIMISTIC_WRITE)
      for (let offset = 0; offset < ordered.length; offset += 32) {
        check();

        const group = ordered.slice(offset, offset + 32);

        const granted = new Set(
          (
            await host.lockRecords(
              group.map(([, target]) => target.id),
              { ...options.lock, signal },
            )
          ).map(primaryIdentity),
        );

        for (const [key] of group) if (!granted.has(key)) skipped.add(key);
      }

    for (const [key, target] of ordered) {
      check();

      if (skipped.has(key)) {
        matchedCount++;
        skippedCount++;

        continue;
      }

      const before = await host.read(target.id);

      if (!before || !evaluatePredicate(schema, before, target.predicate, target.id)) continue;

      matchedCount++;

      let returned: QueryRow = { id: target.id, document: before };

      if (update) {
        returned = await host.write(target.id, target.changes!, before);
        if (!jsonValuesEqual(before, returned.document)) modifiedCount++;
      } else {
        host.remove(target.id);
        deletedCount++;
      }

      if (options.returning === "ids") {
        resultMemory.add(target.id);
        ids.push(target.id);
      }

      if (options.returning === "entities") {
        returned = { id: returned.id, document: visibleDocument(schema, returned.document) };
        resultMemory.add(returned);
        entities.push(returned);
      }
    }

    await host.prepareRelations({ ...options, signal });

    host.observe("matchedRecords", matchedCount);
    host.observe("modifiedRecords", modifiedCount);
    host.observe("deletedRecords", deletedCount);
    host.observe("skippedRecords", skippedCount);

    return {
      matchedCount,
      modifiedCount,
      deletedCount,
      skippedCount,
      missingCount,
      ...(options.returning === "ids" ? { ids } : {}),
      ...(options.returning === "entities" ? { entities } : {}),
    };
  } catch (error) {
    if (error instanceof IndexRequiredError) host.observe("rejectedUnindexedMutations");

    tx.abort();

    if (error instanceof IndexRequiredError)
      throw new IndexRequiredError(
        collection,
        error.reason,
        update ? "update" : "delete",
        [...fields].sort(),
      );

    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    selection.close();

    host.observe("durationMs", performance.now() - started);

    resultMemory.close();
    memory.release();
  }
}
