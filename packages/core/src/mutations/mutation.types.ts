import type { PrimaryKeyValue } from "../generation/primary-key.js";
import type { DocumentRecord } from "../catalog/collection-schema-model.js";
import type { QueryPredicate } from "../query/model/query.js";
import type { LockOptions } from "../concurrency/record-lock-manager.js";
export type BatchInput<T> = Iterable<T> | AsyncIterable<T>;
export type RecordSelector =
  | { readonly id: PrimaryKeyValue; readonly where?: never }
  | { readonly where: QueryPredicate; readonly id?: never };
export type BatchUpdate = RecordSelector & { readonly changes: DocumentRecord };
export type BatchDelete = RecordSelector;
export interface MutationOptions {
  readonly signal?: AbortSignal;
  /** Safety limit for the whole invocation; independent chunk counts are summed. */
  readonly maxAffectedRows?: number;
  /** Updates return post-write values; deletes return protected pre-delete values. */
  readonly returning?: "none" | "ids" | "entities";
  readonly lock?: LockOptions;
}
export interface BatchMutationOptions extends MutationOptions {
  /** Atomic by default. Chunked mode commits independently in input order.
   * Duplicate targets across chunks are applied again; counts are summed per chunk.
   * Core transactions accept only atomic execution.
   */
  readonly mode?: "atomic" | "chunked";
  readonly batchSize?: number;
}
export interface MutationResult {
  readonly matchedCount: number;
  readonly modifiedCount: number;
  readonly deletedCount: number;
  readonly skippedCount: number;
  readonly missingCount: number;
  readonly ids?: readonly PrimaryKeyValue[];
  readonly entities?: readonly {
    readonly id: PrimaryKeyValue;
    readonly document: DocumentRecord;
  }[];
}
export type UpdateResult = MutationResult;
export type DeleteResult = MutationResult;
export class MultipleRecordsFoundError extends Error {
  public constructor(collection: string) {
    super(`Selector matches multiple records in ${collection}`);
    this.name = "MultipleRecordsFoundError";
  }
}
export class DuplicateMutationTargetError extends Error {
  public constructor() {
    super("Batch selectors overlap on the same primary identity");
    this.name = "DuplicateMutationTargetError";
  }
}
