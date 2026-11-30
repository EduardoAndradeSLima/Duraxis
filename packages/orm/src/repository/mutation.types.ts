import type {
  PrimaryKeyValue,
  BatchInput,
  BatchMutationOptions,
  MutationOptions,
  MutationResult,
} from "@duraxis/core";
import type { WriteInput } from "../metadata/entity-metadata.js";
import type { Where } from "../query/where-operator.js";
export type RecordSelector<TEntity extends object> =
  | { readonly id: PrimaryKeyValue; readonly where?: never }
  | { readonly where: Where<TEntity>; readonly id?: never };
export type BatchUpdate<TEntity extends object> = RecordSelector<TEntity> & {
  readonly changes: WriteInput<TEntity>;
};
export type BatchDelete<TEntity extends object> = RecordSelector<TEntity>;
export type RepositoryMutationResult<TEntity extends object> = Omit<MutationResult, "entities"> & {
  readonly entities?: readonly TEntity[];
};
export type UpdateResult<TEntity extends object = object> = RepositoryMutationResult<TEntity>;
export type DeleteResult<TEntity extends object = object> = RepositoryMutationResult<TEntity>;
export type { BatchInput, BatchMutationOptions, MutationOptions };
export class ChunkMutationError extends Error {
  public constructor(
    public readonly committedChunks: number,
    public readonly committedOperations: number,
    public readonly result: MutationResult,
    cause: unknown,
  ) {
    super("Chunked mutation stopped; preceding chunks remain committed", { cause });
    this.name = "ChunkMutationError";
  }
}
