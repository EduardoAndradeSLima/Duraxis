import type { AggregateQuery, RelationalRow } from "@duraxis/core";
import { JoinGraph } from "../query/join-graph.js";
import { types } from "node:util";
import {
  explainMutationPlan,
  captureDocumentInput,
  PrimaryKeyCodec,
  iterateBatch,
} from "@duraxis/core";
import type {
  BatchInput,
  BatchMutationOptions,
  MutationOptions,
  MutationResult,
  BatchUpdate as CoreBatchUpdate,
  BatchDelete as CoreBatchDelete,
  QueryPredicate,
} from "@duraxis/core";
import type { Where } from "../query/where-operator.js";
import {
  ChunkMutationError,
  type BatchUpdate,
  type BatchDelete,
  type RepositoryMutationResult,
} from "./mutation.types.js";
import {
  UniqueIndexViolationError,
  TransactionConcurrency,
  type PrimaryKeyValue,
  type LogicalQuery,
  type QueryPage,
  type QueryRow,
  type Transaction,
} from "@duraxis/core";
import {
  DuplicateRecordError,
  InvalidColumnError,
  InvalidQueryError,
  UniqueIndexViolationOrmError,
} from "../errors/index.js";
import { EntityMapper } from "../mapping/entity-mapper.js";
import type { WriteInput, EntityMetadata } from "../metadata/entity-metadata.js";
import type { FindOptions, FindPage, Relations } from "../query/find-options.js";
import { QueryBuilder } from "../query/query-builder.js";
import { QueryMapper } from "../query/query-mapper.js";
import type { RepositoryRuntime } from "./repository-options.js";
import { relationGraph } from "../relations/relation-graph.js";
import { RelationOperations } from "../relations/relation-operations.js";

export class Repository<TEntity extends object> {
  readonly #entityMapper: EntityMapper<TEntity>;
  readonly #queryMapper: QueryMapper<TEntity>;

  public constructor(
    public readonly metadata: EntityMetadata<TEntity>,
    private readonly runtime: RepositoryRuntime,
  ) {
    this.#entityMapper = new EntityMapper(metadata);
    this.#queryMapper = new QueryMapper(metadata);
  }

  public create(data: Partial<TEntity>): TEntity {
    this.runtime.assertUsable();
    return this.#entityMapper.create(data);
  }

  public insert(entity: WriteInput<TEntity>): Promise<TEntity> {
    return this.persist(entity, "insert");
  }

  public save(entity: WriteInput<TEntity>): Promise<TEntity> {
    return this.upsert(entity);
  }

  public upsert(entity: WriteInput<TEntity>): Promise<TEntity> {
    return this.persist(entity, "upsert");
  }

  public update(
    id: PrimaryKeyValue,
    changes: WriteInput<TEntity>,
    options: MutationOptions = {},
  ): Promise<RepositoryMutationResult<TEntity>> {
    return this.executeMutation(
      "updateOne",
      { type: "comparison", field: "$id", operator: "eq", value: id },
      changes,
      options,
    );
  }

  public updateById(
    id: PrimaryKeyValue,
    changes: WriteInput<TEntity>,
    options: MutationOptions = {},
  ): Promise<RepositoryMutationResult<TEntity>> {
    return this.update(id, changes, options);
  }

  public updateOne(
    where: Where<TEntity>,
    changes: WriteInput<TEntity>,
    options: MutationOptions = {},
  ): Promise<RepositoryMutationResult<TEntity>> {
    return this.executeMutation("updateOne", this.#queryMapper.where(where), changes, options);
  }

  public updateMany(
    where: Where<TEntity>,
    changes: WriteInput<TEntity>,
    options: MutationOptions = {},
  ): Promise<RepositoryMutationResult<TEntity>> {
    return this.executeMutation("updateMany", this.#queryMapper.where(where), changes, options);
  }

  public deleteOne(
    where: Where<TEntity>,
    options: MutationOptions = {},
  ): Promise<RepositoryMutationResult<TEntity>> {
    return this.executeMutation("deleteOne", this.#queryMapper.where(where), undefined, options);
  }

  public deleteMany(
    where: Where<TEntity>,
    options: MutationOptions = {},
  ): Promise<RepositoryMutationResult<TEntity>> {
    return this.executeMutation("deleteMany", this.#queryMapper.where(where), undefined, options);
  }

  public updateByIds(
    ids: BatchInput<PrimaryKeyValue>,
    changes: WriteInput<TEntity>,
    options: BatchMutationOptions = {},
  ): Promise<RepositoryMutationResult<TEntity>> {
    return this.executeBatch(
      (async function* () {
        for await (const id of ids) yield { id };
      })(),
      true,
      options,
      true,
      changes,
    );
  }

  public deleteByIds(
    ids: BatchInput<PrimaryKeyValue>,
    options: BatchMutationOptions = {},
  ): Promise<RepositoryMutationResult<TEntity>> {
    return this.executeBatch(
      (async function* () {
        for await (const id of ids) yield { id };
      })(),
      false,
      options,
      true,
    );
  }

  public updateBatch(
    operations: BatchInput<BatchUpdate<TEntity>>,
    options: BatchMutationOptions = {},
  ): Promise<RepositoryMutationResult<TEntity>> {
    return this.executeBatch(operations, true, options);
  }

  public deleteBatch(
    operations: BatchInput<BatchDelete<TEntity>>,
    options: BatchMutationOptions = {},
  ): Promise<RepositoryMutationResult<TEntity>> {
    return this.executeBatch(operations, false, options);
  }

  private mutationResult({
    entities,
    ...counts
  }: MutationResult): RepositoryMutationResult<TEntity> {
    return {
      ...counts,
      ...(entities ? { entities: entities.map((row) => this.hydrate(row)) } : {}),
    };
  }

  private async executeMutation(
    operation: "updateOne" | "updateMany" | "deleteOne" | "deleteMany",
    predicate: QueryPredicate,
    changes: WriteInput<TEntity> | undefined,
    options: MutationOptions,
  ): Promise<RepositoryMutationResult<TEntity>> {
    this.runtime.assertUsable();

    let result: MutationResult | undefined;

    const captured =
      changes === undefined
        ? undefined
        : captureDocumentInput(
            this.#entityMapper.serialize(changes as Partial<TEntity>).document,
            this.runtime.database.resources,
            this.runtime.database.resourceLimits,
          );

    try {
      await this.write(async (tx) => {
        result =
          operation === "updateOne" || operation === "updateMany"
            ? await tx[operation](this.metadata.collection, predicate, captured!.document, options)
            : await tx[operation](this.metadata.collection, predicate, options);
      });
    } finally {
      captured?.release();
    }

    return this.mutationResult(result!);
  }

  private async executeBatch(
    input: BatchInput<BatchDelete<TEntity> | BatchUpdate<TEntity>>,
    update: boolean,
    options: BatchMutationOptions,
    deduplicate = false,
    homogeneousChanges?: WriteInput<TEntity>,
  ): Promise<RepositoryMutationResult<TEntity>> {
    this.runtime.assertUsable();
    if (options.mode && options.mode !== "atomic" && options.mode !== "chunked")
      throw new Error("Invalid batch mode");

    if (options.mode === "chunked" && this.runtime.transaction)
      throw new Error("Chunked mutations are forbidden inside a transaction");

    const batchSize = options.batchSize ?? 256;

    if (
      !Number.isSafeInteger(batchSize) ||
      batchSize < 1 ||
      batchSize > this.runtime.database.resourceLimits.maxPendingWrites
    )
      throw new RangeError("Invalid batchSize");

    const homogeneous =
      homogeneousChanges === undefined
        ? undefined
        : captureDocumentInput(
            this.#entityMapper.serialize(homogeneousChanges as Partial<TEntity>).document,
            this.runtime.database.resources,
            this.runtime.database.resourceLimits,
          );

    try {
      const repository = this;

      async function* mapped(): AsyncIterable<CoreBatchDelete | CoreBatchUpdate> {
        for await (const operation of iterateBatch(input, options.signal)) {
          options.signal?.throwIfAborted();

          if (
            !operation ||
            typeof operation !== "object" ||
            types.isProxy(operation) ||
            (Object.getPrototypeOf(operation) !== Object.prototype &&
              Object.getPrototypeOf(operation) !== null) ||
            Object.hasOwn(operation, "id") === Object.hasOwn(operation, "where")
          )
            throw new TypeError("Exactly one selector is required");

          if (
            Object.values(Object.getOwnPropertyDescriptors(operation)).some(
              (descriptor) => !("value" in descriptor),
            )
          )
            throw new InvalidColumnError("Mutation accessors are not supported");

          const selector =
            operation.where !== undefined
              ? { where: repository.#queryMapper.where(operation.where) }
              : {
                  id: PrimaryKeyCodec.normalize(
                    repository.metadata.columnForProperty(repository.metadata.primaryKey)!.type as
                      "string" | "number" | "date",
                    operation.id,
                  ),
                };

          const captured =
            update && !deduplicate && "changes" in operation
              ? captureDocumentInput(
                  repository.#entityMapper.serialize(operation.changes as Partial<TEntity>)
                    .document,
                  repository.runtime.database.resources,
                  repository.runtime.database.resourceLimits,
                )
              : undefined;

          try {
            yield captured ? { ...selector, changes: captured.document } : selector;
          } finally {
            captured?.release();
          }
        }
      }

      const run = async (
        operations: BatchInput<CoreBatchDelete | CoreBatchUpdate>,
        chunkOptions: BatchMutationOptions,
      ): Promise<MutationResult> => {
        let result: MutationResult | undefined;

        await this.write(async (tx) => {
          if (deduplicate) {
            const ids = (async function* () {
              for await (const operation of operations) {
                if (operation.id === undefined) throw new TypeError("ID required");
                yield operation.id;
              }
            })();

            result = update
              ? await tx.updateByIds(
                  this.metadata.collection,
                  ids,
                  homogeneous!.document,
                  chunkOptions,
                )
              : await tx.deleteByIds(this.metadata.collection, ids, chunkOptions);
          } else
            result = update
              ? await tx.updateBatch(
                  this.metadata.collection,
                  operations as BatchInput<CoreBatchUpdate>,
                  chunkOptions,
                )
              : await tx.deleteBatch(this.metadata.collection, operations, chunkOptions);
        });

        return result!;
      };

      if (options.mode !== "chunked") return this.mutationResult(await run(mapped(), options));

      let committedChunks = 0,
        committedOperations = 0;

      let result: MutationResult = {
        matchedCount: 0,
        modifiedCount: 0,
        deletedCount: 0,
        skippedCount: 0,
        missingCount: 0,
      };

      let chunk: (CoreBatchDelete | CoreBatchUpdate)[] = [];

      let budget = this.runtime.database.createMaterializationBudget<
        CoreBatchDelete | CoreBatchUpdate
      >();

      const returnedBudget = this.runtime.database.createMaterializationBudget<unknown>();

      const flush = async () => {
        const remaining =
          options.maxAffectedRows === undefined
            ? undefined
            : options.maxAffectedRows - result.matchedCount;

        const next = await run(chunk, { ...options, mode: "atomic", maxAffectedRows: remaining });

        committedChunks++;

        committedOperations += chunk.length;

        result = {
          matchedCount: result.matchedCount + next.matchedCount,
          modifiedCount: result.modifiedCount + next.modifiedCount,
          deletedCount: result.deletedCount + next.deletedCount,
          skippedCount: result.skippedCount + next.skippedCount,
          missingCount: result.missingCount + next.missingCount,
          ...(options.returning === "ids"
            ? { ids: [...(result.ids ?? []), ...(next.ids ?? [])] }
            : {}),
          ...(options.returning === "entities"
            ? { entities: [...(result.entities ?? []), ...(next.entities ?? [])] }
            : {}),
        };

        for (const value of next.ids ?? next.entities ?? []) returnedBudget.add(value);

        chunk = [];

        budget.close();

        budget = this.runtime.database.createMaterializationBudget<
          CoreBatchDelete | CoreBatchUpdate
        >();
      };

      try {
        for await (const operation of mapped()) {
          options.signal?.throwIfAborted();

          budget.add(operation);

          chunk.push(operation);

          if (chunk.length === batchSize) await flush();
        }

        if (chunk.length) await flush();

        return this.mutationResult(result);
      } catch (cause) {
        throw new ChunkMutationError(committedChunks, committedOperations, result, cause);
      } finally {
        budget.close();
        returnedBudget.close();
      }
    } finally {
      homogeneous?.release();
    }
  }

  private async persist(
    input: WriteInput<TEntity>,
    operation: "insert" | "upsert",
  ): Promise<TEntity> {
    this.runtime.assertUsable();

    let result: TEntity | undefined;

    const captured = captureDocumentInput(
      this.#entityMapper.serialize(input as Partial<TEntity>).document,
      this.runtime.database.resources,
      this.runtime.database.resourceLimits,
    );

    try {
      await this.write(async (tx) => {
        try {
          const written =
            operation === "insert"
              ? await tx.insertDocument(this.metadata.collection, captured.document)
              : await tx.upsertDocument(this.metadata.collection, captured.document);

          result = this.#entityMapper.hydrate(written.id, written.document);
        } catch (cause) {
          if (cause instanceof Error && cause.message.startsWith("Record already exists"))
            throw new DuplicateRecordError(cause.message);

          throw cause;
        }
      });
    } finally {
      captured.release();
    }

    if (!result) throw new Error("Persistence returned no entity");

    return result;
  }

  public delete(
    id: PrimaryKeyValue,
    options: MutationOptions = {},
  ): Promise<RepositoryMutationResult<TEntity>> {
    return this.executeMutation(
      "deleteOne",
      { type: "comparison", field: "$id", operator: "eq", value: id },
      undefined,
      options,
    );
  }

  public async findById(
    id: PrimaryKeyValue,
    options: Pick<FindOptions<TEntity>, "relations" | "signal" | "lock"> = {},
  ): Promise<TEntity | null> {
    this.runtime.assertUsable();
    if (options.relations) {
      const graph = relationGraph(this.metadata, this.runtime.registry, options.relations);

      const rows = await this.queryRows(
        {
          collection: this.metadata.collection,
          alias: graph.rootAlias,
          joins: graph.joins,
          resultMode: "roots",
          where: { type: "comparison", field: "$id", operator: "eq", value: id },
          limit: 1,
          lock: options.lock,
        },
        options.signal,
      );

      return graph.hydrate(rows, (row) => this.hydrate(row))[0] ?? null;
    }

    if (options.lock) {
      if (!this.runtime.transaction)
        throw new InvalidQueryError("Record locking requires a transaction context");

      await this.runtime.transaction.lockRecord(this.metadata.collection, id, {
        ...options.lock,
        signal: options.signal
          ? AbortSignal.any([options.signal, ...(options.lock.signal ? [options.lock.signal] : [])])
          : options.lock.signal,
      });
    }

    if (this.runtime.transaction) {
      if (
        !options.lock &&
        options.signal &&
        this.runtime.transaction.concurrency === TransactionConcurrency.PESSIMISTIC_WRITE
      )
        await this.runtime.transaction.lockRecord(this.metadata.collection, id, {
          signal: options.signal,
        });

      const document = await this.runtime.transaction.getDocument(this.metadata.collection, id);

      if (!document) return null;

      const entity = this.#entityMapper.hydrate(id, document);

      return entity;
    }

    const page = await this.runtime.database.queryPage(
      {
        collection: this.metadata.collection,
        where: { type: "comparison", field: "$id", operator: "eq", value: id },
        limit: 1,
      },
      { signal: options.signal },
    );

    const row = page.rows[0];
    if (!row) return null;

    const entity = this.#entityMapper.hydrate(row.id, row.document);

    return entity;
  }

  public async findOne(options: FindOptions<TEntity> = {}): Promise<TEntity | null> {
    const graph = relationGraph(this.metadata, this.runtime.registry, options.relations);
    const rows = await this.queryRows({ ...this.mapFind(options), limit: 1 }, options.signal);
    return graph.hydrate(rows, (row) => this.hydrate(row))[0] ?? null;
  }

  public async find(options: FindOptions<TEntity> = {}): Promise<readonly TEntity[]> {
    const graph = relationGraph(this.metadata, this.runtime.registry, options.relations);
    return graph.hydrate(await this.queryRows(this.mapFind(options), options.signal), (row) =>
      this.hydrate(row),
    );
  }

  public async findPage(options: FindOptions<TEntity>): Promise<FindPage<TEntity>> {
    const graph = relationGraph(this.metadata, this.runtime.registry, options.relations);
    const page = await this.queryPage(this.mapFind(options), options.signal);

    return {
      items: graph.hydrate(page.rows, (row) => this.hydrate(row)),
      nextCursor: page.nextCursor,
    };
  }

  public async exists(options: FindOptions<TEntity> = {}): Promise<boolean> {
    return (await this.findOne(options)) != null;
  }

  public async count(
    options: Pick<FindOptions<TEntity>, "where" | "signal"> = {},
  ): Promise<number> {
    const query = this.#queryMapper.map(options);

    const rows = await this.sourceAggregateAll(
      {
        ...query,
        relational: {
          select: [{ type: "aggregate", function: "count", field: "*", alias: "count" }],
        },
      },
      options.signal,
    );

    return rows[0]!.count as number;
  }

  public createQueryBuilder<A extends string = "root">(
    alias: A = "root" as A,
  ): QueryBuilder<TEntity, Record<A, TEntity>> {
    this.runtime.assertUsable();

    return new QueryBuilder(
      this.#queryMapper,
      {
        mutate: (operation, predicate, changes, options) =>
          this.executeMutation(operation, predicate, changes, options),
        explainMutation: async (predicate, operation, lock) => {
          this.runtime.assertUsable();
          if (this.runtime.transaction)
            return this.runtime.transaction.explainMutation(
              this.metadata.collection,
              predicate,
              operation,
              lock,
            );
          const explained = await this.runtime.database.explain({
            collection: this.metadata.collection,
            where: predicate,
            accessPolicy: "require-index",
          });
          return explainMutationPlan(explained.plan, operation, !!lock);
        },
        aggregateRows: (query, signal) => this.sourceAggregateAll(query, signal),
        aggregateStream: (query, signal) => this.sourceAggregate(query, signal),
        queryRows: (query, signal) => this.queryRows(query, signal),
        queryPage: (query, signal) => this.queryPage(query, signal),
        count: async (query, signal) => {
          if (!query.lock) {
            const rows = await this.sourceAggregateAll(
              {
                ...query,
                resultMode: undefined,
                relational: {
                  select: [
                    {
                      type: "aggregate",
                      function: query.joins?.length ? "countDistinct" : "count",
                      field: query.joins?.length ? "$id" : "*",
                      alias: "count",
                    },
                  ],
                },
              },
              signal,
            );

            return rows[0]!.count as number;
          }

          let count = 0;

          for await (const _row of this.sourceQuery(query, signal)) count++;

          return count;
        },
        hydrate: (row) => this.hydrate(row),
        explain: (query) => (this.runtime.transaction ?? this.runtime.database).explain(query),
      },
      this.metadata.collection,
      undefined,
      new JoinGraph(this.metadata as unknown as EntityMetadata, this.runtime.registry, alias),
    );
  }

  public relations<K extends Extract<keyof TEntity, string>>(
    property: K,
  ): RelationOperations<TEntity> {
    this.runtime.assertUsable();
    const relation = this.metadata.relationForProperty(property);

    if (!relation) throw new Error(`Unknown relation: ${this.metadata.collection}.${property}`);
    return new RelationOperations(this.metadata, relation, (action) => this.write(action));
  }

  private hydrate(row: QueryRow): TEntity {
    return this.#entityMapper.hydrate(row.id, row.document);
  }

  private mapFind(options: FindOptions<TEntity>): LogicalQuery {
    if (options.lock && !this.runtime.transaction)
      throw new InvalidQueryError("Record locking requires a transaction context");

    const query = this.#queryMapper.map(options);
    const graph = relationGraph(this.metadata, this.runtime.registry, options.relations);

    return graph.joins.length
      ? { ...query, alias: graph.rootAlias, joins: graph.joins, resultMode: "roots" }
      : query;
  }

  private async queryRows(query: LogicalQuery, signal?: AbortSignal): Promise<readonly QueryRow[]> {
    this.runtime.assertUsable();

    const rows: QueryRow[] = [];
    const memory = this.runtime.database.createMaterializationBudget<QueryRow>();

    try {
      for await (const row of this.sourceQuery(query, signal)) {
        memory.add(row);
        rows.push(row);
      }
    } finally {
      memory.close();
    }

    return rows;
  }

  private queryPage(query: LogicalQuery, signal?: AbortSignal): Promise<QueryPage> {
    this.runtime.assertUsable();
    return this.runtime.transaction
      ? this.runtime.transaction.queryPage(query, { signal })
      : this.runtime.database.queryPage(query, { signal });
  }

  private sourceAggregateAll(
    query: AggregateQuery,
    signal?: AbortSignal,
  ): Promise<readonly RelationalRow[]> {
    this.runtime.assertUsable();
    return (this.runtime.transaction ?? this.runtime.database).aggregateAll(query, { signal });
  }

  private sourceAggregate(
    query: AggregateQuery,
    signal?: AbortSignal,
  ): AsyncIterable<RelationalRow> {
    this.runtime.assertUsable();
    return (this.runtime.transaction ?? this.runtime.database).aggregate(query, { signal });
  }

  private sourceQuery(query: LogicalQuery, signal?: AbortSignal): AsyncIterable<QueryRow> {
    this.runtime.assertUsable();
    return this.runtime.transaction
      ? this.runtime.transaction.query(query, { signal })
      : this.runtime.database.query(query, { signal });
  }

  private async write(action: (transaction: Transaction) => Promise<void> | void): Promise<void> {
    try {
      if (this.runtime.transaction) await action(this.runtime.transaction);
      else await this.runtime.database.transaction(action);
    } catch (cause) {
      if (cause instanceof UniqueIndexViolationError)
        throw new UniqueIndexViolationOrmError(cause.message, cause);
      if (cause instanceof Error && /Immutable|Primary key/.test(cause.message))
        throw new InvalidColumnError(cause.message);
      throw cause;
    }
  }
}
