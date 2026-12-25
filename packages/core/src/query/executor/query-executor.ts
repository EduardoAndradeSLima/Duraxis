import { rootFieldName, distinctStrategy } from "../planner/relational-planning.js";
import { indexedValue } from "../../catalog/collection-schema-model.js";
import {
  GlobalAggregate,
  HashAggregate,
  StreamingGroupAggregate,
  RelationalProjection,
  RelationalFilter,
  HashDistinct,
  StreamingDistinct,
  RelationalSort,
  type RelationalOperator,
} from "./operators/relational-operators.js";
import type { AggregateQuery, RelationalRow } from "../model/relational.js";
import type { PrimaryKeyValue } from "../../generation/primary-key.js";
import { materialize } from "../../resources/resource-manager.js";
import type { AccessPath, LogicalQuery, QueryOrder } from "../model/query.js";
import { FieldMemory } from "../../security/encrypted-document.js";
import { decodeQueryCursor, encodeQueryCursor, type CursorKeyring } from "../model/cursor.js";
import { validateQuery } from "../validation/query-validator.js";

import { queryDecryption, type QueryContext, type QueryMetrics } from "../context/query-context.js";
import { compareIndexScalars } from "../../indexes/index-key.js";
import { fieldDefinition, type IndexScalar } from "../../catalog/collection-schema-model.js";
import type { QueryRow } from "./predicate.js";
import { joinSchema } from "../model/join-schema.js";
import { JoinedRoots } from "./operators/batched-index-join.js";
import type { CollectionDefinition } from "../../catalog/collection-schema-model.js";

import {
  PrimaryMultiLookup,
  PrimaryRangeScan,
  SecondaryMultiLookup,
  CollectionScan,
  Filter,
  Limit,
  PrimaryLookup,
  Projection,
  projectRow,
  SecondaryIndexRangeScan,
  SecondaryIndexScan,
  Sort,
  UniqueIndexLookup,
  type QueryOperator,
  type SortSpillStore,
} from "./operators/operators.js";

class CursorAfter implements QueryOperator {
  public readonly name = "CursorAfter";
  public readonly ordering;

  public constructor(
    readonly input: QueryOperator,
    readonly orderBy: readonly QueryOrder[],
    readonly values: readonly (IndexScalar | undefined)[],
    readonly id: PrimaryKeyValue,
    readonly collection: string,
    readonly schemaOverride?: CollectionDefinition,
  ) {
    this.ordering = input.ordering;
  }

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    const schema = this.schemaOverride ?? context.catalog.get(this.collection)!;
    const compareId = compareIndexScalars;

    for await (const row of this.input.execute(context)) {
      let comparison = 0;

      for (let i = 0; i < this.orderBy.length; i++) {
        const order = this.orderBy[i]!;
        const actualRaw = fieldDefinition(schema, order.field)?.primary
          ? row.id
          : Object.hasOwn(row.document, order.field)
            ? row.document[order.field]
            : undefined;

        let actual: IndexScalar | undefined;

        if (actualRaw === undefined) actual = undefined;
        else if (
          fieldDefinition(schema, order.field)?.type == "date" &&
          typeof actualRaw == "string"
        )
          actual = new Date(actualRaw);
        else actual = actualRaw as IndexScalar;

        const expected = this.values[i];

        comparison =
          actual === undefined || expected === undefined
            ? actual === expected
              ? 0
              : actual === undefined
                ? -1
                : 1
            : compareIndexScalars(actual, expected);

        if (comparison) {
          if (order.direction == "DESC") comparison = -comparison;
          break;
        }
      }
      if (!comparison) comparison = compareId(row.id, this.id);
      if (comparison > 0) yield row;
    }
  }
}

export interface QueryPage {
  readonly rows: readonly QueryRow[];
  readonly nextCursor: string | null;
}

export interface QueryExecutorOptions {
  readonly maxSortRowsInMemory?: number;
  readonly sortSpill?: SortSpillStore;
  readonly cursorEncryption?: CursorKeyring;
  readonly cursorNamespace?: string;
  readonly signal?: AbortSignal;
  readonly onMetrics?: (metrics: Readonly<QueryMetrics>) => void;
}

export class QueryExecutor {
  public constructor(private readonly options: QueryExecutorOptions = {}) {
    if ("cursorSigningKey" in options)
      throw new TypeError("Unsupported beta cursor configuration; use cursorEncryption");
  }

  public access(path: AccessPath): QueryOperator {
    switch (path.type) {
      case "primary-multi-lookup":
        return new PrimaryMultiLookup(path.collection, path.ids);
      case "primary-range-scan":
        return new PrimaryRangeScan(path.collection, path.range);
      case "secondary-multi-lookup":
        return new SecondaryMultiLookup(path.collection, path.index, path.prefix, path.values);
      case "collection-scan":
        return new CollectionScan(path.collection, path.direction);

      case "primary-lookup":
        return new PrimaryLookup(path.collection, path.id);

      case "unique-index-lookup":
        return new UniqueIndexLookup(path.collection, path.index, path.values);

      case "secondary-index-scan":
        return new SecondaryIndexScan(path.collection, path.index, path.direction);

      case "secondary-index-range-scan": {
        const { collection, index, direction, type: _type, ...range } = path;
        return new SecondaryIndexRangeScan(collection, index, range, direction);
      }
    }
  }

  private semanticPipeline(
    context: QueryContext,
    query: LogicalQuery,
    source: QueryOperator,
    forceDeterministicSort = false,
    executionLimit: number | undefined = query.limit,
  ): QueryOperator {
    validateQuery(query, context.catalog, context.limits);
    let operator = source;
    const schema = joinSchema(query, context.catalog);

    if (query.where) operator = new Filter(operator, query.where, query.collection, schema);

    if (query.joins?.length && (query.resultMode === "roots" || query.resultMode === "root-ids"))
      operator = new JoinedRoots(
        operator,
        query.collection,
        query.orderBy,
        query.resultMode !== "root-ids",
        schema,
      );

    const orderBy = query.orderBy ?? [];

    const needsOrdering = forceDeterministicSort || query.orderBy != null || query.cursor != null;

    if (needsOrdering && !this.orderingSatisfies(operator, orderBy))
      operator = new Sort(
        operator,
        query.collection,
        orderBy,
        {
          maxRowsInMemory: this.options.maxSortRowsInMemory,
          spill: this.options.sortSpill,
        },
        schema,
      );

    if (query.cursor) {
      const cursor = decodeQueryCursor(
        query.cursor,
        context.generation,
        schema,
        query,
        this.signingKey(),
        this.options.cursorNamespace,
      );

      operator = new CursorAfter(
        operator,
        orderBy,
        cursor.values,
        cursor.id,
        query.collection,
        schema,
      );
    }

    if (executionLimit != null) operator = new Limit(operator, executionLimit);
    return operator;
  }

  private orderingSatisfies(operator: QueryOperator, requested: readonly QueryOrder[]): boolean {
    const produced = operator.ordering;
    return (
      produced?.deterministic == true &&
      produced.fields.length == requested.length &&
      produced.fields.every(
        (field, index) =>
          field.field == requested[index]!.field && field.direction == requested[index]!.direction,
      )
    );
  }

  private signingKey(): CursorKeyring {
    if (!this.options.cursorEncryption)
      throw new Error("Cursor operations require an encryption keyring");

    return this.options.cursorEncryption;
  }

  public execute(
    context: QueryContext,
    query: LogicalQuery,
    source: QueryOperator,
  ): AsyncIterable<QueryRow> {
    if (query.relational) throw new Error("Use aggregate() for relational queries");

    let operator = this.semanticPipeline(context, query, source);

    if (query.projection) operator = new Projection(operator, query.projection);

    const decryption = queryDecryption(context, query);
    return (async function* () {
      const source = operator.execute(context);
      for await (const row of decryption ? decryption.rows(source) : source) {
        const memory =
          decryption && new FieldMemory(context.resources, context.limits.maxDocumentDepth);
        try {
          const result = decryption ? decryption.apply(row, memory!) : row;
          context.metrics.outputRows++;
          yield result;
        } finally {
          memory?.release();
        }
      }
    })();
  }

  public async *aggregate(
    context: QueryContext,
    query: AggregateQuery,
    source: QueryOperator,
  ): AsyncIterable<RelationalRow> {
    validateQuery(query, context.catalog, context.limits);
    const schema = joinSchema(query, context.catalog);
    let input: QueryOperator = query.where
      ? new Filter(source, query.where, query.collection, schema)
      : source;
    const only = query.relational.select.length === 1 ? query.relational.select[0] : undefined;
    if (
      !query.relational.groupBy?.length &&
      only?.type === "aggregate" &&
      ["min", "max"].includes(only.function) &&
      input.ordering?.fields[0] !== undefined &&
      rootFieldName(query, input.ordering.fields[0].field) === rootFieldName(query, only.field) &&
      input.ordering.fields[0].direction === (only.function === "min" ? "ASC" : "DESC")
    ) {
      const previous = input;
      input = {
        name: "IndexBoundary",
        ordering: previous.ordering,
        async *execute(context) {
          for await (const row of previous.execute(context)) {
            if (
              indexedValue(row.document, only.field, fieldDefinition(schema, only.field), row.id) ==
              null
            )
              continue;
            yield row;
            break;
          }
        },
      };
    }
    const groups = query.relational.groupBy ?? [];
    const streaming =
      groups.length > 0 &&
      groups.every(
        (field, index) =>
          input.ordering?.fields[index] !== undefined &&
          rootFieldName(query, input.ordering.fields[index]!.field) === rootFieldName(query, field),
      );
    const aggregated =
      groups.length > 0 || query.relational.select.some((e) => e.type === "aggregate");
    let operator: RelationalOperator = !aggregated
      ? new RelationalProjection(input, query)
      : !groups.length
        ? new GlobalAggregate(input, query)
        : streaming
          ? new StreamingGroupAggregate(input, query)
          : new HashAggregate(input, query);
    if (query.relational.having) operator = new RelationalFilter(operator, query);
    if (query.relational.distinct) {
      const ordered = distinctStrategy(query, input.ordering?.fields ?? []) === "streaming";
      operator = ordered ? new StreamingDistinct(operator) : new HashDistinct(operator);
    }
    if (query.orderBy?.length) operator = new RelationalSort(operator, query);
    if (query.limit === 0) return;
    let count = 0;

    for await (const row of operator.execute(context)) {
      context.assertActive();
      context.metrics.aggregateOutputRows++;
      context.metrics.outputRows++;
      yield row;
      if (++count === query.limit) break;
    }
  }

  public async page(
    context: QueryContext,
    query: LogicalQuery,
    source: QueryOperator,
  ): Promise<QueryPage> {
    if (query.relational)
      throw new Error("Relational queries do not support cursor pages; use aggregate()");
    if (query.joins?.length && query.resultMode !== "roots")
      throw new Error("Joined cursor pagination requires resultMode roots");

    const lookahead = query.limit == null || query.limit === 0 ? query.limit : query.limit + 1;
    const operator = this.semanticPipeline(context, query, source, true, lookahead);

    const rows: QueryRow[] = [];
    let boundary: QueryRow | undefined;
    let nextCursor: string | null = null;
    const decryption = queryDecryption(context, query);
    const results = materialize<QueryRow>(context.resources, context.limits);

    try {
      const input = operator.execute(context);
      for await (const row of decryption ? decryption.rows(input) : input) {
        if (boundary) {
          nextCursor = encodeQueryCursor(
            context.generation,
            joinSchema(query, context.catalog),
            query,
            boundary,
            this.signingKey(),
            this.options.cursorNamespace,
          );
          break;
        }
        const projected = query.projection ? projectRow(row, query.projection) : row;
        const memory =
          decryption && new FieldMemory(context.resources, context.limits.maxDocumentDepth);
        try {
          const result = decryption ? decryption.apply(projected, memory!) : projected;
          results.add(result);
          rows.push(result);
        } finally {
          memory?.release();
        }
        // The cursor needs the original sort keys, even when the projection omits them.
        if (rows.length === query.limit) boundary = row;
      }
    } finally {
      results.close();
    }

    context.metrics.outputRows += rows.length;
    this.options.onMetrics?.(Object.freeze({ ...context.metrics }));
    return { rows, nextCursor };
  }
}
