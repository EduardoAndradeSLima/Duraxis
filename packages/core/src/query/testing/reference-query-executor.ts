import type { AggregateQuery, RelationalRow } from "../model/relational.js";
import {
  QueryExecutor,
  type QueryExecutorOptions,
  type QueryPage,
} from "../executor/query-executor.js";
import type { QueryRow } from "../executor/predicate.js";
import type { LogicalQuery, LogicalJoin } from "../model/query.js";
import type { QueryContext } from "../context/query-context.js";
import { CollectionScan, type QueryOperator } from "../executor/operators/operators.js";
import {
  indexedValue,
  fieldDefinition,
  type DocumentRecord,
} from "../../catalog/collection-schema-model.js";
import { compareIndexScalars } from "../../indexes/index-key.js";
import { evaluatePredicate } from "../executor/predicate.js";

class ReferenceJoin implements QueryOperator {
  public readonly name = "ReferenceNestedLoopJoin";
  public constructor(
    readonly input: QueryOperator,
    readonly query: LogicalQuery,
    readonly join: LogicalJoin,
  ) {}

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    const rootAlias = this.query.alias ?? this.query.collection;
    const targetSchema = context.catalog.get(this.join.collection)!;

    const sourceCollection =
      this.join.source === rootAlias
        ? this.query.collection
        : this.query.joins!.find((j) => j.alias === this.join.source)!.collection;

    const sourceSchema = context.catalog.get(sourceCollection)!;

    const attach = (row: QueryRow, target: QueryRow | null): QueryRow => {
      const document: DocumentRecord = { ...row.document };

      for (const [alias, schema, value] of [
        [rootAlias, context.catalog.get(this.query.collection)!, row],
        [this.join.alias, targetSchema, target],
      ] as const) {
        document[`${alias}.$id`] = value?.id ?? null;

        for (const [field, definition] of Object.entries(schema.fields ?? {})) {
          if (value && !definition.primary && !Object.hasOwn(value.document, field)) continue;
          document[`${alias}.${field}`] = !value
            ? null
            : definition.type === "json"
              ? value.document[field]
              : indexedValue(value.document, field, definition, value.id);
        }
      }

      return { id: row.id, document, bindings: { ...row.bindings, [this.join.alias]: target } };
    };

    for await (const row of this.input.execute(context)) {
      const source = this.join.source === rootAlias ? row : row.bindings?.[this.join.source];

      let found = false;

      if (source)
        for await (const target of context.scanCollection(this.join.collection)) {
          const matches = this.join.keys.every((key) => {
            const a = indexedValue(
              source.document,
              key.source,
              fieldDefinition(sourceSchema, key.source),
              source.id,
            );

            const b = indexedValue(
              target.document,
              key.target,
              fieldDefinition(targetSchema, key.target),
              target.id,
            );

            return a != null && b != null && compareIndexScalars(a, b) === 0;
          });

          if (
            matches &&
            (!this.join.on ||
              evaluatePredicate(targetSchema, target.document, this.join.on, target.id))
          ) {
            found = true;
            yield attach(row, target);
          }
        }

      if (!found && this.join.type === "left") yield attach(row, null);
    }
  }
}

export class ReferenceQueryExecutor {
  private readonly executor: QueryExecutor;

  public constructor(options?: QueryExecutorOptions) {
    this.executor = new QueryExecutor(options);
  }

  public execute(context: QueryContext, query: LogicalQuery): AsyncIterable<QueryRow> {
    return this.executor.execute(context, query, this.source(query));
  }

  public aggregate(context: QueryContext, query: AggregateQuery): AsyncIterable<RelationalRow> {
    return this.executor.aggregate(context, query, this.source(query));
  }

  public page(context: QueryContext, query: LogicalQuery): Promise<QueryPage> {
    return this.executor.page(context, query, this.source(query));
  }
  private source(query: LogicalQuery): QueryOperator {
    let source: QueryOperator = new CollectionScan(query.collection);
    for (const join of query.joins ?? []) source = new ReferenceJoin(source, query, join);
    return source;
  }
}
