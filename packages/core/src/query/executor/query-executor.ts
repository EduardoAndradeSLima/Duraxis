import type { PrimaryKeyValue } from "../../generation/primary-key.js";
import { materialize } from "../../resources/resource-manager.js";
import type { AccessPath, LogicalQuery, QueryOrder } from "../model/query.js";
import { decodeQueryCursor, encodeQueryCursor, type CursorKeyring } from "../model/cursor.js";
import { validateQuery } from "../validation/query-validator.js";

import type { QueryContext } from "../context/query-context.js";
import { compareIndexScalars } from "../../indexes/index-key.js";
import { fieldDefinition, type IndexScalar } from "../../catalog/collection-schema.js";
import type { QueryRow } from "./predicate.js";
import { joinSchema } from "../model/join-schema.js";
import { JoinedRoots } from "./operators/batched-index-join.js";
import type { CollectionDefinition } from "../../catalog/collection-schema.js";

import {
  PrimaryMultiLookup,
  PrimaryRangeScan,
  SecondaryMultiLookup,
  CollectionScan,
  Filter,
  Limit,
  PrimaryLookup,
  Projection,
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
            ? actual == expected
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
  readonly cursorSigningKey?: Uint8Array;
  readonly cursorEncryption?: CursorKeyring;
  readonly cursorNamespace?: string;
  readonly signal?: AbortSignal;
}

export class QueryExecutor {
  public constructor(private readonly options: QueryExecutorOptions = {}) {}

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

  private signingKey(): Uint8Array | CursorKeyring {
    if (this.options.cursorEncryption) return this.options.cursorEncryption;

    const key = this.options.cursorSigningKey;

    if (!(key instanceof Uint8Array) || key.byteLength < 32)
      throw new Error("Cursor operations require a signing key of at least 32 bytes");

    return key;
  }

  public execute(
    context: QueryContext,
    query: LogicalQuery,
    source: QueryOperator,
  ): AsyncIterable<QueryRow> {
    let operator = this.semanticPipeline(context, query, source);
    if (query.projection) operator = new Projection(operator, query.projection);
    return operator.execute(context);
  }

  public async page(
    context: QueryContext,
    query: LogicalQuery,
    source: QueryOperator,
  ): Promise<QueryPage> {
    if (query.joins?.length && query.resultMode !== "roots")
      throw new Error("Joined cursor pagination requires resultMode roots");

    const lookahead = query.limit == null ? undefined : query.limit + 1;
    const operator = this.semanticPipeline(context, query, source, true, lookahead);

    const raw: QueryRow[] = [];

    const results = materialize<QueryRow>(context.resources, context.limits);

    try {
      for await (const row of operator.execute(context)) {
        results.add(row);
        raw.push(row);
      }
    } finally {
      results.close();
    }

    const schema = joinSchema(query, context.catalog);
    const hasMore = query.limit != null && query.limit > 0 && raw.length > query.limit;

    if (hasMore) raw.pop();

    const nextCursor =
      hasMore && raw.length
        ? encodeQueryCursor(
            context.generation,
            schema,
            query,
            raw[raw.length - 1]!,
            this.signingKey(),
            this.options.cursorNamespace,
          )
        : null;

    const rows = query.projection
      ? raw.map((row) => ({
          ...row,
          id: row.id,
          document: Object.fromEntries(
            query
              .projection!.filter((f) => Object.hasOwn(row.document, f))
              .map((f) => [f, row.document[f]]),
          ),
        }))
      : raw;

    return { rows, nextCursor };
  }
}
