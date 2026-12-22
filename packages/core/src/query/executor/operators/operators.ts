import { primaryIdentity, type PrimaryKeyValue } from "../../../generation/primary-key.js";
import { estimateBytes } from "../../../resources/resource-manager.js";
import type {
  CollectionDefinition,
  DocumentRecord,
  IndexScalar,
} from "../../../catalog/collection-schema-model.js";
import type { QueryContext } from "../../context/query-context.js";
import type { LogicalIndexRange, QueryOrder, QueryPredicate } from "../../model/query.js";
import type { SecondaryIndexLogicalRange } from "../../../indexes/secondary/secondary-index-manager.js";
import { compareRows, evaluatePredicate, type QueryRow } from "../predicate.js";

export interface OperatorOrdering {
  readonly fields: readonly QueryOrder[];
  readonly deterministic: boolean;
}

export interface QueryOperator {
  readonly name: string;
  readonly ordering?: OperatorOrdering;
  execute(context: QueryContext): AsyncIterable<QueryRow>;
}

export class PrimaryLookup implements QueryOperator {
  public readonly name = "PrimaryLookup";
  public readonly ordering: OperatorOrdering = { fields: [], deterministic: true };

  public constructor(
    readonly collection: string,
    readonly id: PrimaryKeyValue,
  ) {}

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    const document = await context.getDocument(this.collection, this.id);
    if (document) yield { id: this.id, document };
  }
}

export class EmptyResult implements QueryOperator {
  public readonly name = "EmptyResult";
  public async *execute(): AsyncIterable<QueryRow> {}
}

export class PrimaryMultiLookup implements QueryOperator {
  public readonly name = "PrimaryMultiLookup";

  public constructor(
    readonly collection: string,
    readonly ids: readonly PrimaryKeyValue[],
  ) {}

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    const seen = new Set<string>();
    const memory = context.resources.reserve({});

    let bytes = 0;
    let batch: PrimaryKeyValue[] = [];

    try {
      for (const raw of this.ids) {
        const id = context.normalizeId(this.collection, raw);
        const key = primaryIdentity(id);

        if (seen.has(key)) continue;

        bytes += key.length * 2 + 64;

        memory.resize({ workingBytes: bytes });
        seen.add(key);

        batch.push(id);

        if (batch.length === 64) {
          yield* context.getDocumentsMany(this.collection, batch);
          batch = [];
        }
      }

      if (batch.length) yield* context.getDocumentsMany(this.collection, batch);
    } finally {
      memory.release();
    }
  }
}

export class PrimaryRangeScan implements QueryOperator {
  public readonly name = "PrimaryRangeScan";

  public constructor(
    readonly collection: string,
    readonly range: LogicalIndexRange,
  ) {}

  public execute(context: QueryContext): AsyncIterable<QueryRow> {
    return context.scanPrimaryRange(this.collection, this.range);
  }
}
export class SecondaryMultiLookup implements QueryOperator {
  public readonly name = "SecondaryMultiLookup";

  public constructor(
    readonly collection: string,
    readonly index: string,
    readonly prefix: readonly IndexScalar[],
    readonly values: readonly IndexScalar[],
  ) {}

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    const seen = new Set<string>();
    const memory = context.resources.reserve({});

    let bytes = 0;
    let batch: (readonly IndexScalar[])[] = [];

    try {
      for (const value of this.values) {
        const key = JSON.stringify(value);

        if (seen.has(key)) continue;

        bytes += key.length * 2 + 64;

        memory.resize({ workingBytes: bytes });
        seen.add(key);

        batch.push([...this.prefix, value]);

        if (batch.length === 64) {
          yield* context.lookupMany(this.collection, this.index, batch);
          batch = [];
        }
      }

      if (batch.length) yield* context.lookupMany(this.collection, this.index, batch);
    } finally {
      memory.release();
    }
  }
}
export class UniqueIndexLookup implements QueryOperator {
  public readonly name = "UniqueIndexLookup";
  public readonly ordering: OperatorOrdering = { fields: [], deterministic: true };

  public constructor(
    readonly collection: string,
    readonly index: string,
    readonly values: readonly IndexScalar[],
  ) {}

  public execute(context: QueryContext): AsyncIterable<QueryRow> {
    return context.scanIndex(this.collection, this.index, { eq: this.values, limit: 1 });
  }
}

export class SecondaryIndexScan implements QueryOperator {
  public readonly name = "SecondaryIndexScan";
  public readonly ordering?: OperatorOrdering;

  public constructor(
    readonly collection: string,
    readonly index: string,
    readonly direction: "ASC" | "DESC" = "ASC",
    ordering?: OperatorOrdering,
  ) {
    this.ordering = ordering;
  }

  public execute(context: QueryContext): AsyncIterable<QueryRow> {
    return context.scanIndex(this.collection, this.index, { direction: this.direction });
  }
}

export interface SecondaryRange {
  readonly prefix?: readonly IndexScalar[];
  readonly range?: SecondaryIndexLogicalRange;
  readonly gt?: readonly IndexScalar[];
  readonly gte?: readonly IndexScalar[];
  readonly lt?: readonly IndexScalar[];
  readonly lte?: readonly IndexScalar[];
}

export class SecondaryIndexRangeScan implements QueryOperator {
  public readonly name = "SecondaryIndexRangeScan";
  public readonly ordering?: OperatorOrdering;

  public constructor(
    readonly collection: string,
    readonly index: string,
    readonly range: SecondaryRange,
    readonly direction: "ASC" | "DESC" = "ASC",
    ordering?: OperatorOrdering,
  ) {
    this.ordering = ordering;
  }

  public execute(context: QueryContext): AsyncIterable<QueryRow> {
    return context.scanIndex(this.collection, this.index, {
      ...this.range,
      direction: this.direction,
    });
  }
}

export class CollectionScan implements QueryOperator {
  public readonly name = "CollectionScan";

  public constructor(
    readonly collection: string,
    readonly direction: "ASC" | "DESC" = "ASC",
  ) {}

  public execute(context: QueryContext): AsyncIterable<QueryRow> {
    return context.scanCollection(this.collection, { direction: this.direction });
  }
}

export class Filter implements QueryOperator {
  public readonly name = "Filter";
  public readonly ordering;

  public constructor(
    readonly input: QueryOperator,
    readonly predicate: QueryPredicate,
    readonly collection: string,
    readonly schemaOverride?: CollectionDefinition,
  ) {
    this.ordering = input.ordering;
  }

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    const schema = this.schemaOverride ?? context.catalog.get(this.collection);

    if (!schema) throw new Error(`Unknown collection: ${this.collection}`);

    for await (const row of this.input.execute(context)) {
      context.assertActive();
      if (evaluatePredicate(schema, row.document, this.predicate, row.id)) yield row;
    }
  }
}

export interface SortSpillStore {
  write(rows: readonly QueryRow[] | AsyncIterable<QueryRow>): Promise<string>;
  read(handle: string): AsyncIterable<QueryRow>;
  delete(handle: string): Promise<void>;
}

export class QueryMemoryLimitError extends Error {
  public constructor(message = "Query materialization memory limit exceeded") {
    super(message);
    this.name = "QueryMemoryLimitError";
  }
}

export class Sort implements QueryOperator {
  public readonly name = "Sort";
  public readonly ordering: OperatorOrdering;

  public constructor(
    readonly input: QueryOperator,
    readonly collection: string,
    readonly orders: readonly QueryOrder[],
    readonly options: { readonly maxRowsInMemory?: number; readonly spill?: SortSpillStore } = {},
    readonly schemaOverride?: CollectionDefinition,
  ) {
    this.ordering = { fields: orders, deterministic: true };
  }

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    const schema = this.schemaOverride ?? context.catalog.get(this.collection);

    if (!schema) throw new Error(`Unknown collection: ${this.collection}`);

    const maximum = this.options.maxRowsInMemory ?? 10_000;
    if (!Number.isSafeInteger(maximum) || maximum < 2) throw new Error("Invalid sort memory limit");

    const compare = (a: QueryRow, b: QueryRow) => compareRows(schema, this.orders, a, b);

    const memory = context.resources.child({});
    const chunkMemory = memory.reserve({});

    let chunkBytes = 0;
    let spilledBytes = 0;

    const disk = memory.reserve({});
    const spill = this.options.spill;

    let chunk: QueryRow[] = [];
    let runs: string[] = [];

    const active = new Set<string>();

    const write = async (rows: readonly QueryRow[] | AsyncIterable<QueryRow>) => {
      const bounded = async function* () {
        for await (const row of rows) {
          spilledBytes += estimateBytes(
            row,
            context.limits.maxQueryWorkingBytes,
            context.limits.maxDocumentDepth + 2,
          );

          disk.resize({ spillBytes: spilledBytes });

          yield row;
        }
      };
      const handle = await spill!.write(bounded());
      active.add(handle);
      return handle;
    };

    const merge = async function* (handles: readonly string[]): AsyncIterable<QueryRow> {
      const iterators = handles.map((handle) => spill!.read(handle)[Symbol.asyncIterator]());

      try {
        const heads = await Promise.all(iterators.map((iterator) => iterator.next()));

        while (true) {
          let selected = -1;
          for (let i = 0; i < heads.length; i++)
            if (
              !heads[i]!.done &&
              (selected < 0 || compare(heads[i]!.value, heads[selected]!.value) < 0)
            )
              selected = i;

          if (selected < 0) break;

          context.assertActive();

          yield heads[selected]!.value;

          heads[selected] = await iterators[selected]!.next();
        }
      } finally {
        await Promise.all(iterators.map((iterator) => iterator.return?.()));
      }
    };

    try {
      for await (const row of this.input.execute(context)) {
        const size = estimateBytes(
          row,
          context.limits.maxQueryWorkingBytes,
          context.limits.maxDocumentDepth + 2,
        );

        if (
          chunkBytes + size > Math.floor(context.limits.maxQueryWorkingBytes / 2) &&
          chunk.length &&
          spill
        ) {
          chunk.sort(compare);
          runs.push(await write(chunk));
          chunk = [];
          chunkBytes = 0;
          chunkMemory.resize({});
        }

        chunkMemory.resize({ workingBytes: chunkBytes + size });
        chunkBytes += size;
        chunk.push(row);

        if (chunk.length < maximum) continue;
        if (!this.options.spill) throw new QueryMemoryLimitError();

        chunk.sort(compare);
        runs.push(await write(chunk));
        chunk = [];
        chunkBytes = 0;
        chunkMemory.resize({});
      }

      if (runs.length == 0) {
        chunk.sort(compare);

        for (const row of chunk) {
          context.assertActive();
          yield row;
        }

        return;
      }

      if (chunk.length) {
        chunk.sort(compare);
        runs.push(await write(chunk));
      }

      while (runs.length > 32) {
        const consolidated: string[] = [];

        for (let i = 0; i < runs.length; i += 32) {
          const group = runs.slice(i, i + 32);
          const handle = await write(merge(group));

          consolidated.push(handle);

          await Promise.all(group.map((item) => spill!.delete(item)));

          for (const item of group) active.delete(item);
        }

        runs = consolidated;
      }

      yield* merge(runs);
    } finally {
      try {
        const cleanup = await Promise.allSettled(
          [...active].map((handle) => spill!.delete(handle)),
        );

        const failures = cleanup.filter((r) => r.status == "rejected");

        if (failures.length)
          throw new AggregateError(
            failures.map((r) => r.reason),
            "Sort spill cleanup failed",
          );
      } finally {
        memory.close();
      }
    }
  }
}

export class Limit implements QueryOperator {
  public readonly name = "Limit";
  public readonly ordering;

  public constructor(
    readonly input: QueryOperator,
    readonly count: number,
  ) {
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid query limit");
    this.ordering = input.ordering;
  }

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    if (this.count == 0) return;

    let count = 0;

    for await (const row of this.input.execute(context)) {
      context.assertActive();
      yield row;
      if (++count >= this.count) return;
    }
  }
}

export function projectRow(row: QueryRow, fields: readonly string[]): QueryRow {
  const document: DocumentRecord = {};
  for (const field of fields)
    if (Object.hasOwn(row.document, field)) document[field] = row.document[field];
  return { ...row, document };
}

export class Projection implements QueryOperator {
  public readonly name = "Projection";
  public readonly ordering;

  public constructor(
    readonly input: QueryOperator,
    readonly fields: readonly string[],
  ) {
    this.ordering = input.ordering;
  }

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    for await (const row of this.input.execute(context)) {
      context.assertActive();

      yield projectRow(row, this.fields);
    }
  }
}

abstract class SetOperator implements QueryOperator {
  public abstract readonly name: string;

  public constructor(
    readonly inputs: readonly QueryOperator[],
    readonly maxSetEntries = 100_000,
  ) {
    if (inputs.length == 0) throw new Error("Set operator requires inputs");
  }

  protected async ids(context: QueryContext, input: QueryOperator): Promise<Map<string, QueryRow>> {
    const result = new Map<string, QueryRow>();
    const memory = context.resources.reserve({});

    let bytes = 0;

    for await (const row of input.execute(context)) {
      context.assertActive();
      if (result.size >= this.maxSetEntries && !result.has(primaryIdentity(row.id)))
        throw new QueryMemoryLimitError();

      if (!result.has(primaryIdentity(row.id))) {
        bytes += estimateBytes(
          row,
          context.limits.maxQueryWorkingBytes,
          context.limits.maxDocumentDepth + 2,
        );

        memory.resize({ workingBytes: bytes });
      }

      result.set(primaryIdentity(row.id), row);
    }

    return result;
  }

  public abstract execute(context: QueryContext): AsyncIterable<QueryRow>;
}

export class Union extends SetOperator {
  public readonly name = "Union";

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    const seen = new Set<string>();
    const memory = context.resources.reserve({});

    let bytes = 0;

    for (const input of this.inputs)
      for await (const row of input.execute(context)) {
        context.assertActive();

        if (seen.has(primaryIdentity(row.id))) continue;
        if (seen.size >= this.maxSetEntries) throw new QueryMemoryLimitError();

        bytes += String(row.id).length * 2 + 48;
        memory.resize({ workingBytes: bytes });
        seen.add(primaryIdentity(row.id));

        yield row;
      }
  }
}

export class Intersection extends SetOperator {
  public readonly name = "Intersection";

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    const [first, ...rest] = this.inputs;
    const candidates = await this.ids(context, first!);

    for (const input of rest) {
      const current = await this.ids(context, input);
      for (const id of candidates.keys()) if (!current.has(id)) candidates.delete(id);
    }

    for (const row of candidates.values()) {
      context.assertActive();
      yield row;
    }
  }
}

export class Difference extends SetOperator {
  public readonly name = "Difference";

  public constructor(
    readonly universe: QueryOperator,
    readonly excluded: QueryOperator,
    maxSetEntries = 100_000,
  ) {
    super([universe, excluded], maxSetEntries);
  }

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    const excluded = new Set<string>();
    const memory = context.resources.reserve({});
    let bytes = 0;

    for await (const row of this.excluded.execute(context))
      if (!excluded.has(primaryIdentity(row.id))) {
        if (excluded.size >= this.maxSetEntries) throw new QueryMemoryLimitError();

        bytes += String(row.id).length * 2 + 48;

        memory.resize({ workingBytes: bytes });
        excluded.add(primaryIdentity(row.id));
      }

    for await (const row of this.universe.execute(context)) {
      context.assertActive();
      if (!excluded.has(primaryIdentity(row.id))) yield row;
    }
  }
}
