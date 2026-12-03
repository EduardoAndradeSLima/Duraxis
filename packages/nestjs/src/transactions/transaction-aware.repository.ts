import { TransactionContextClosedError } from "./transaction.errors.js";
import {
  MutationQueryBuilder,
  QueryBuilder,
  type DuraxisORM,
  type EntityClass,
  type Repository,
} from "@duraxis/orm";
import type { TransactionExecutionContext } from "./transaction-context.manager.js";
import type { TransactionManager } from "./transaction.manager.js";

const WRITE_METHODS = new Set<PropertyKey>([
  "insert",
  "save",
  "update",
  "upsert",
  "delete",
  "updateOne",
  "updateMany",
  "updateByIds",
  "updateBatch",
  "deleteOne",
  "deleteMany",
  "deleteByIds",
  "deleteBatch",
]);

const BUILDER_METHODS = new Set<PropertyKey>([
  "innerJoin",
  "leftJoin",
  "innerJoinAndSelect",
  "leftJoinAndSelect",
  "withJoinOptions",
  "update",
  "delete",
  "where",
  "andWhere",
  "orWhere",
  "andWhereGroup",
  "orWhereGroup",
  "notWhere",
  "orderBy",
  "select",
  "addSelect",
  "count",
  "countDistinct",
  "sum",
  "avg",
  "min",
  "max",
  "groupBy",
  "addGroupBy",
  "having",
  "andHaving",
  "orHaving",
  "distinct",
  "limit",
  "cursor",
  "withSignal",
  "setLock",
  "setOnLocked",
]);

const BUILDER_TERMINALS = new Set<PropertyKey>([
  "execute",
  "getMany",
  "getOne",
  "getCount",
  "getPage",
  "getRawOne",
  "getRawMany",
  "streamRaw",
  "explain",
  "toLogicalQuery",
]);

interface BuilderStep {
  readonly method: PropertyKey;
  readonly arguments: readonly unknown[];
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value == "object" || typeof value == "function") &&
    value != null &&
    typeof Reflect.get(value, "then") == "function"
  );
}

function transactionAwareBuilder<TEntity extends object, A extends string>(
  entity: EntityClass<TEntity>,
  baseRepository: Repository<TEntity>,
  transactions: TransactionManager,
  captured: TransactionExecutionContext | undefined,
  alias: A,
  steps: readonly BuilderStep[] = [],
): QueryBuilder<TEntity, Record<A, TEntity>> {
  const target = baseRepository.createQueryBuilder(alias);
  return new Proxy(target, {
    get(_target, property) {
      if (BUILDER_METHODS.has(property))
        return (...arguments_: readonly unknown[]) =>
          transactionAwareBuilder(entity, baseRepository, transactions, captured, alias, [
            ...steps,
            { method: property, arguments: arguments_ },
          ]);

      if (BUILDER_TERMINALS.has(property))
        return (...arguments_: readonly unknown[]) => {
          transactions.assertCapturedContext(captured);

          if (property === "execute") transactions.assertWriteAllowed("mutation.execute");

          const invoke = (): unknown => {
            let builder: object = transactions
              .resolveRepository(entity, baseRepository)
              .createQueryBuilder(alias);

            for (const step of steps) {
              const method: unknown = Reflect.get(builder, step.method);

              if (typeof method != "function") throw new TypeError("Invalid QueryBuilder method");

              const next: unknown = Reflect.apply(method, builder, step.arguments);

              if (!(next instanceof QueryBuilder) && !(next instanceof MutationQueryBuilder))
                throw new TypeError("QueryBuilder chain returned an invalid value");

              builder = next;
            }

            const terminal = Reflect.get(builder, property);

            if (typeof terminal != "function") throw new TypeError("Invalid QueryBuilder terminal");

            return Reflect.apply(terminal, builder, arguments_);
          };

          const creationContext = transactions.currentContext();

          if (property === "streamRaw")
            return {
              [Symbol.asyncIterator]() {
                let iterator: AsyncIterator<unknown> | undefined;
                let iterationContext: TransactionExecutionContext | undefined;

                let finished = false;

                return {
                  async next() {
                    if (finished) return { done: true as const, value: undefined };

                    try {
                      if (!iterator) {
                        transactions.assertCapturedContext(captured);
                        transactions.assertCapturedContext(creationContext);

                        iterationContext = transactions.currentContext();

                        iterator = (invoke() as AsyncIterable<unknown>)[Symbol.asyncIterator]();
                      } else {
                        transactions.assertCapturedContext(iterationContext);

                        if (!iterationContext && transactions.currentContext())
                          throw new TransactionContextClosedError();
                      }

                      const result = (await transactions.track(
                        iterator.next(),
                      )) as IteratorResult<unknown>;

                      finished = result.done === true;

                      return result;
                    } catch (error) {
                      finished = true;

                      await iterator?.return?.();

                      throw error;
                    }
                  },
                  async return() {
                    finished = true;

                    return (
                      (await iterator?.return?.()) ?? { done: true as const, value: undefined }
                    );
                  },
                  async throw(error: unknown) {
                    finished = true;

                    if (iterator?.throw) return await iterator.throw(error);

                    throw error;
                  },
                };
              },
            };

          const result = invoke();

          return isPromiseLike(result) ? transactions.track(result) : result;
        };

      const value: unknown = Reflect.get(target, property, target);
      return typeof value == "function" ? value.bind(target) : value;
    },
  });
}

export function createTransactionAwareRepository<TEntity extends object>(
  entity: EntityClass<TEntity>,
  baseRepository: Repository<TEntity>,
  transactions: TransactionManager,
): Repository<TEntity> {
  return new Proxy(baseRepository, {
    get(_, property) {
      if (property == "createQueryBuilder")
        return (alias = "root") =>
          transactionAwareBuilder(
            entity,
            baseRepository,
            transactions,
            transactions.currentContext(),
            alias,
          );

      if (property == "relations")
        return (...arguments_: readonly unknown[]) => {
          const captured = transactions.currentContext();

          return new Proxy(Object.create(null) as object, {
            get(_target, operation) {
              return (...operationArguments: readonly unknown[]) => {
                transactions.assertCapturedContext(captured);

                if (operation == "add" || operation == "remove")
                  transactions.assertWriteAllowed(`relations.${String(operation)}`);

                const current = transactions.resolveRepository(entity, baseRepository);

                const relationMethod = Reflect.get(current, property, current);

                if (typeof relationMethod != "function")
                  throw new TypeError("Invalid Repository relation method");

                const operations = Reflect.apply(relationMethod, current, arguments_) as object;
                const value: unknown = Reflect.get(operations, operation, operations);

                if (typeof value != "function") throw new TypeError("Invalid relation operation");

                const result: unknown = Reflect.apply(value, operations, operationArguments);

                return isPromiseLike(result) ? transactions.track(result) : result;
              };
            },
          });
        };

      const effective = transactions.resolveRepository(entity, baseRepository);
      const value: unknown = Reflect.get(effective, property, effective);
      if (typeof value != "function") return value;

      return (...arguments_: readonly unknown[]) => {
        if (WRITE_METHODS.has(property)) transactions.assertWriteAllowed(String(property));

        const current = transactions.resolveRepository(entity, baseRepository);
        const method = Reflect.get(current, property, current);

        if (typeof method != "function") throw new TypeError("Invalid Repository method");

        const result: unknown = Reflect.apply(method, current, arguments_);

        return isPromiseLike(result) ? transactions.track(result) : result;
      };
    },
  });
}

export function createTransactionAwareOrm(
  orm: DuraxisORM,
  transactions: TransactionManager,
): DuraxisORM {
  return new Proxy(orm, {
    get(target, property) {
      if (property == "getRepository")
        return <TEntity extends object>(entity: EntityClass<TEntity>): Repository<TEntity> =>
          transactions.getRepository(entity);

      if (property == "transaction")
        return (...arguments_: readonly unknown[]) => {
          if (transactions.currentContext()) transactions.rejectMixedTransaction();
          const method = Reflect.get(target, property, target);

          if (typeof method != "function") throw new TypeError("Invalid ORM transaction method");
          return Reflect.apply(method, target, arguments_);
        };

      const value: unknown = Reflect.get(target, property, target);

      return typeof value == "function" ? value.bind(target) : value;
    },
  });
}
