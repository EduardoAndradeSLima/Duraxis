import type { TransactionConcurrency } from "@duraxis/core";
import type { EntityClass } from "../metadata/entity-metadata.js";
import type { Repository } from "../repository/repository.js";

export interface TransactionContext {
  readonly transactionId?: string;
  readonly concurrency?: TransactionConcurrency;
  readonly signal?: AbortSignal;
  getRepository<TEntity extends object>(entity: EntityClass<TEntity>): Repository<TEntity>;
}
