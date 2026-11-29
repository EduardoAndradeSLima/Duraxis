import type { TransactionConcurrency } from "@duraxis/core";
import { AsyncLocalStorage } from "node:async_hooks";
import type { TransactionContext } from "@duraxis/orm";

export interface PhysicalTransactionState {
  readonly concurrency?: TransactionConcurrency;
  readonly ancestorTransactionIds?: readonly string[];
  readonly manager: TransactionContext;
  readonly pending: Set<Promise<unknown>>;
  active: boolean;
  rollbackOnly: boolean;
}

export interface TransactionExecutionContext {
  readonly physical: PhysicalTransactionState;
  readonly readOnly: boolean;
  readonly newTransaction: boolean;
}

export class TransactionContextManager {
  readonly #storage = new AsyncLocalStorage<ReadonlyMap<object, TransactionExecutionContext>>();

  public transactionIds(): readonly string[] {
    const ids = new Set<string>();

    for (const context of this.#storage.getStore()?.values() ?? []) {
      if (!context.physical.active) continue;

      for (const id of context.physical.ancestorTransactionIds ?? []) ids.add(id);

      const id = context.physical.manager.transactionId;

      if (id) ids.add(id);
      if (ids.size > 32) throw new Error("Transaction ancestry limit exceeded");
    }

    return [...ids];
  }

  public current(connectionIdentity: object): TransactionExecutionContext | undefined {
    return this.#storage.getStore()?.get(connectionIdentity);
  }

  public async run<TResult>(
    connectionIdentity: object,
    context: TransactionExecutionContext,
    callback: () => Promise<TResult>,
  ): Promise<TResult> {
    const contexts = new Map(this.#storage.getStore() ?? []);
    contexts.set(connectionIdentity, context);
    return await this.#storage.run(contexts, callback);
  }

  public async suspend<TResult>(
    connectionIdentity: object,
    callback: () => Promise<TResult>,
  ): Promise<TResult> {
    const contexts = new Map(this.#storage.getStore() ?? []);
    contexts.delete(connectionIdentity);
    return await this.#storage.run(contexts, callback);
  }
}
