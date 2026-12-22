import {
  fieldDefinition,
  indexedValue,
  type DocumentRecord,
  type CollectionDefinition,
  type IndexScalar,
} from "../../../catalog/collection-schema-model.js";
import { encodeSecondaryKey, compareIndexScalars } from "../../../indexes/index-key.js";
import { primaryIdentity } from "../../../generation/primary-key.js";
import { estimateBytes } from "../../../resources/resource-manager.js";
import type { QueryContext } from "../../context/query-context.js";
import type { PhysicalJoin } from "../../planner/physical-plan.js";
import { compareRows, evaluatePredicate, type QueryRow } from "../predicate.js";
import type { QueryOrder } from "../../model/query.js";
import type { QueryOperator } from "./operators.js";

const identity = (values: readonly IndexScalar[]) =>
  Buffer.from(encodeSecondaryKey(values)).toString("hex");

export class BatchedIndexJoin implements QueryOperator {
  public readonly name = "BatchedIndexJoin";
  public readonly ordering;

  public constructor(
    readonly input: QueryOperator,
    readonly rootCollection: string,
    readonly rootAlias: string,
    readonly join: PhysicalJoin,
  ) {
    this.ordering = input.ordering;
  }

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    const memory = context.resources.reserve({});
    const cacheMemory = context.resources.reserve({});

    const cache = new Map<string, { rows: QueryRow[]; bytes: number }>();

    let cacheBytes = 0;

    const cacheBudget = Math.floor(context.limits.maxQueryWorkingBytes / 8);

    let bytes = 0;

    const charge = (value: unknown) => {
      bytes +=
        estimateBytes(
          value,
          context.limits.maxQueryWorkingBytes,
          context.limits.maxDocumentDepth + 6,
        ) + 96;
      memory.resize({ workingBytes: bytes });
    };

    const rootSchema = context.catalog.get(this.rootCollection)!;
    const targetSchema = context.catalog.get(this.join.collection)!;

    const keyFor = (row: QueryRow, target: boolean): readonly IndexScalar[] | undefined => {
      const source = target
        ? row
        : this.join.source === this.rootAlias
          ? row
          : row.bindings?.[this.join.source];

      if (!source) return undefined;

      const schema = target ? targetSchema : context.catalog.get(this.join.sourceCollection)!;

      const values = this.join.keys.map((key) => {
        const field = target ? key.target : key.source;
        if (field === "$id") return source.id;
        return indexedValue(source.document, field, fieldDefinition(schema, field), source.id);
      });

      return values.some((value) => value == null) ? undefined : (values as IndexScalar[]);
    };

    const bind = (row: QueryRow, target: QueryRow | null): QueryRow => {
      const binding = target;
      const document: DocumentRecord = { ...row.document };

      if (!row.bindings) {
        document[`${this.rootAlias}.$id`] = row.id;
        for (const [field, value] of Object.entries(row.document))
          document[`${this.rootAlias}.${field}`] =
            fieldDefinition(rootSchema, field)?.type === "date" && typeof value === "string"
              ? new Date(value)
              : value;

        for (const [field, definition] of Object.entries(rootSchema.fields ?? {}))
          if (definition.primary) document[`${this.rootAlias}.${field}`] = row.id;
      }

      for (const field of Object.keys(targetSchema.fields ?? {})) {
        if (!binding) document[`${this.join.alias}.${field}`] = null;
        else if (fieldDefinition(targetSchema, field)?.primary)
          document[`${this.join.alias}.${field}`] = binding.id;
        else if (Object.hasOwn(binding.document, field))
          document[`${this.join.alias}.${field}`] = binding.document[field];
      }

      if (binding)
        for (const [field, value] of Object.entries(binding.document))
          document[`${this.join.alias}.${field}`] =
            fieldDefinition(targetSchema, field)?.type === "date" && typeof value === "string"
              ? new Date(value)
              : value;

      document[`${this.join.alias}.$id`] = binding?.id ?? null;

      return { id: row.id, document, bindings: { ...row.bindings, [this.join.alias]: binding } };
    };

    const run = async function* (
      operator: BatchedIndexJoin,
      batch: readonly QueryRow[],
    ): AsyncIterable<QueryRow> {
      const keys = new Map<string, readonly IndexScalar[]>();

      for (const row of batch) {
        const key = keyFor(row, false);
        if (key) keys.set(identity(key), key);
      }

      charge([...keys]);

      const groups = new Map<string, QueryRow[]>();
      const missing: (readonly IndexScalar[])[] = [];

      for (const [key, values] of keys) {
        const cached = cache.get(key);

        if (cached) {
          cache.delete(key);
          cache.set(key, cached);
          groups.set(key, cached.rows);
        } else missing.push(values);
      }

      for await (const target of context.lookupMany(
        operator.join.collection,
        operator.join.index,
        missing,
        operator.join.indexOnly,
        operator.join.scanFallback,
        operator.join.indexPredicate,
        operator.join.alias,
      )) {
        context.assertActive();

        if (
          operator.join.on &&
          !evaluatePredicate(targetSchema, target.document, operator.join.on, target.id)
        )
          continue;

        const key = keyFor(target, true);

        if (!key) continue;

        const id = identity(key);

        charge(target);

        let group = groups.get(id);
        if (!group) groups.set(id, (group = []));

        group.push(target);
      }

      for (const values of missing) {
        const key = identity(values),
          rows = groups.get(key) ?? [];

        const size =
          estimateBytes(
            rows,
            context.limits.maxQueryWorkingBytes,
            context.limits.maxDocumentDepth + 6,
          ) +
          key.length * 2 +
          96;

        if (!operator.join.cacheEntries || size > cacheBudget) continue;

        while (
          cache.size &&
          (cache.size >= operator.join.cacheEntries || cacheBytes + size > cacheBudget)
        ) {
          const first = cache.keys().next().value!;
          cacheBytes -= cache.get(first)!.bytes;
          cache.delete(first);
        }

        cacheBytes += size;

        cacheMemory.resize({ workingBytes: cacheBytes });
        cache.set(key, { rows, bytes: size });
      }

      for (const row of batch) {
        context.assertActive();

        const key = keyFor(row, false);
        const matches = key ? groups.get(identity(key)) : undefined;

        if (matches?.length) for (const target of matches) yield bind(row, target);
        else if (operator.join.type === "left") yield bind(row, null);
      }
    };

    try {
      let batch: QueryRow[] = [];

      for await (const row of this.input.execute(context)) {
        context.assertActive();

        const size =
          estimateBytes(
            row,
            context.limits.maxQueryWorkingBytes,
            context.limits.maxDocumentDepth + 6,
          ) + 96;

        if (batch.length && bytes + size > Math.floor(context.limits.maxQueryWorkingBytes / 4)) {
          yield* run(this, batch);

          batch = [];
          bytes = 0;

          memory.resize({});
        }

        charge(row);

        batch.push(row);

        if (batch.length === this.join.batchSize) {
          yield* run(this, batch);
          batch = [];
          bytes = 0;
          memory.resize({});
        }
      }

      if (batch.length) yield* run(this, batch);
    } finally {
      memory.release();
      cacheMemory.release();
    }
  }
}

export class JoinedRoots implements QueryOperator {
  public readonly name = "JoinedRoots";
  public readonly ordering;

  public constructor(
    readonly input: QueryOperator,
    readonly collection: string,
    readonly orders: readonly QueryOrder[] = [],
    readonly retainMatches = true,
    readonly schemaOverride?: CollectionDefinition,
  ) {
    this.ordering = input.ordering;
  }

  public async *execute(context: QueryContext): AsyncIterable<QueryRow> {
    const memory = context.resources.reserve({});

    let root: QueryRow | undefined;
    let matches: NonNullable<QueryRow["matches"]>[number][] = [];
    let ordered: {
      binding: NonNullable<QueryRow["matches"]>[number];
      values: readonly (IndexScalar | undefined)[];
    }[] = [];

    const schema = this.schemaOverride ?? context.catalog.get(this.collection)!;
    const sortMatches = this.orders.some((order) => order.field.includes("."));

    let bytes = 0;

    const result = (): QueryRow => {
      if (!this.retainMatches) return { id: root!.id, document: {} };

      if (sortMatches) {
        ordered.sort((a, b) => {
          for (let i = 0; i < this.orders.length; i++) {
            const av = a.values[i],
              bv = b.values[i];

            const comparison =
              av === undefined || bv === undefined
                ? av === bv
                  ? 0
                  : av === undefined
                    ? -1
                    : 1
                : compareIndexScalars(av, bv);

            if (comparison) return this.orders[i]!.direction === "ASC" ? comparison : -comparison;
          }

          return 0;
        });

        return {
          id: root!.id,
          document: root!.document,
          matches: ordered.map((entry) => entry.binding),
        };
      }

      return { id: root!.id, document: root!.document, matches };
    };

    try {
      for await (const row of this.input.execute(context)) {
        context.assertActive();

        if (root && primaryIdentity(root.id) !== primaryIdentity(row.id)) {
          yield result();

          root = undefined;

          matches = [];
          ordered = [];

          bytes = 0;
        }

        if (!root || compareRows(schema, this.orders, row, root) < 0) root = row;

        if (this.retainMatches) {
          bytes +=
            estimateBytes(
              row.bindings,
              context.limits.maxQueryWorkingBytes,
              context.limits.maxDocumentDepth + 6,
            ) + 64;

          if (sortMatches) {
            const values = this.orders.map((order) =>
              indexedValue(row.document, order.field, fieldDefinition(schema, order.field), row.id),
            );

            bytes += estimateBytes(values, context.limits.maxQueryWorkingBytes, 4) + 96;
            ordered.push({ binding: row.bindings ?? {}, values });
          } else matches.push(row.bindings ?? {});

          memory.resize({ workingBytes: bytes });
        }
      }

      if (root) yield result();
    } finally {
      memory.release();
    }
  }
}
