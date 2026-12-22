import { validateRelational } from "../../validation/relational-validator.js";
import {
  fieldDefinition,
  indexedValue,
  type CollectionDefinition,
  type IndexScalar,
} from "../../../catalog/collection-schema-model.js";
import {
  compareIndexScalars,
  encodeCompositeKey,
  encodeScalar,
} from "../../../indexes/index-key.js";
import { estimateBytes } from "../../../resources/resource-manager.js";
import { aggregateKernel, type AggregateState } from "../../aggregation/kernels.js";
import type { AggregateQuery, RelationalRow } from "../../model/relational.js";
import { joinSchema } from "../../model/join-schema.js";
import type { QueryContext } from "../../context/query-context.js";
import { evaluatePredicate, type QueryRow } from "../predicate.js";
import type { QueryOperator } from "./operators.js";

export interface RelationalOperator {
  execute(context: QueryContext): AsyncIterable<RelationalRow>;
}
export function relationalKey(values: readonly IndexScalar[]): string {
  return Buffer.from(encodeCompositeKey(values.map((value) => ({ value })))).toString("hex");
}
function read(schema: CollectionDefinition, row: QueryRow, field: string): IndexScalar {
  return indexedValue(row.document, field, fieldDefinition(schema, field), row.id) ?? null;
}

export class AggregateOperator implements RelationalOperator {
  constructor(
    readonly input: QueryOperator,
    readonly query: AggregateQuery,
    readonly strategy: "global" | "hash" | "streaming",
  ) {}
  async *execute(context: QueryContext): AsyncIterable<RelationalRow> {
    const { select, groupBy = [] } = this.query.relational;
    const schema = joinSchema(this.query, context.catalog);
    const aggregate = select.filter((e) => e.type === "aggregate");
    const kernels = aggregate.map((e) => aggregateKernel(e.function));
    interface Group {
      keys: readonly IndexScalar[];
      states: AggregateState[];
      bytes: number;
    }
    const scope = context.resources.child({});
    const memory = scope.reserve({});
    let total = 0;
    const create = (keys: readonly IndexScalar[]): Group => {
      const fused = new Map<string, AggregateState>();
      const group = {
        keys,
        states: kernels.map((k, i) => {
          const e = aggregate[i]!;
          const key = `${e.function === "sum" || e.function === "avg" ? "numeric" : e.function}:${e.field}`;
          if (!fused.has(key)) fused.set(key, k.initialize());
          return fused.get(key)!;
        }),
        bytes: 128 + kernels.length * 160 + estimateBytes(keys),
      };
      total += group.bytes;
      memory.resize({ workingBytes: total });
      context.metrics.groupsCreated++;
      return group;
    };
    const release = (group: Group) => {
      total -= group.bytes;
      memory.resize({ workingBytes: total });
    };
    const finish = (group: Group): RelationalRow => {
      const output: Record<string, IndexScalar> = Object.create(null);
      let index = 0;
      for (const expression of select)
        output[expression.alias] =
          expression.type === "field"
            ? group.keys[groupBy.indexOf(expression.field)]!
            : kernels[index]!.finalize(group.states[index++]!);
      return Object.freeze(output);
    };
    const accumulate = (group: Group, row: QueryRow) => {
      const values = new Map<string, IndexScalar>();
      const processed = new Set<AggregateState>();
      for (let i = 0; i < aggregate.length; i++) {
        const expression = aggregate[i]!;
        if (!values.has(expression.field))
          values.set(
            expression.field,
            expression.field === "*" ? true : read(schema, row, expression.field),
          );
        const value = values.get(expression.field)!;
        const state = group.states[i]!;
        if (processed.has(state)) continue;
        processed.add(state);
        if (state.distinct && value !== null) {
          const key = Buffer.from(encodeScalar(value)).toString("hex");
          if (!state.distinct.has(key)) {
            const bytes = key.length * 2 + 80;
            total += bytes;
            group.bytes += bytes;
            memory.resize({ workingBytes: total });
          }
        }
        const before = typeof state.extreme === "string" ? state.extreme.length * 2 : 0;
        kernels[i]!.accumulate(state, value);
        const change = (typeof state.extreme === "string" ? state.extreme.length * 2 : 0) - before;
        total += change;
        group.bytes += change;
        memory.resize({ workingBytes: total });
      }
    };
    try {
      const groups = new Map<string, Group>();
      let active: Group | undefined = this.strategy === "global" ? create([]) : undefined;
      let activeKey: string | undefined;
      for await (const row of this.input.execute(context)) {
        context.assertActive();
        context.metrics.aggregateInputRows++;
        const keys = groupBy.map((field) => read(schema, row, field));
        if (this.strategy === "hash") {
          const key = relationalKey(keys);
          let group = groups.get(key);
          if (!group) {
            group = create(keys);
            const bytes = key.length * 2 + 80;
            group.bytes += bytes;
            total += bytes;
            memory.resize({ workingBytes: total });
            groups.set(key, group);
          }
          accumulate(group, row);
        } else {
          if (this.strategy === "streaming") {
            const key = relationalKey(keys);
            if (active && activeKey !== key) {
              const result = finish(active);
              release(active);
              active = undefined;
              yield result;
            }
            if (!active) {
              active = create(keys);
              const keyBytes = key.length * 2 + 80;
              active.bytes += keyBytes;
              total += keyBytes;
              memory.resize({ workingBytes: total });
              activeKey = key;
            }
          }
          accumulate(active!, row);
        }
      }
      if (this.strategy === "hash")
        for (const group of groups.values()) {
          context.assertActive();
          yield finish(group);
        }
      else if (active) yield finish(active);
    } finally {
      scope.close();
    }
  }
}
export class GlobalAggregate extends AggregateOperator {
  constructor(input: QueryOperator, query: AggregateQuery) {
    super(input, query, "global");
  }
}
export class HashAggregate extends AggregateOperator {
  constructor(input: QueryOperator, query: AggregateQuery) {
    super(input, query, "hash");
  }
}
export class StreamingGroupAggregate extends AggregateOperator {
  constructor(input: QueryOperator, query: AggregateQuery) {
    super(input, query, "streaming");
  }
}
export class RelationalProjection implements RelationalOperator {
  constructor(
    readonly input: QueryOperator,
    readonly query: AggregateQuery,
  ) {}
  async *execute(context: QueryContext): AsyncIterable<RelationalRow> {
    const schema = joinSchema(this.query, context.catalog);
    for await (const row of this.input.execute(context)) {
      context.assertActive();
      context.metrics.aggregateInputRows++;
      const output: Record<string, IndexScalar> = Object.create(null);
      for (const expression of this.query.relational.select)
        output[expression.alias] = read(schema, row, expression.field);
      yield Object.freeze(output);
    }
  }
}
export class HashDistinct implements RelationalOperator {
  constructor(
    readonly input: RelationalOperator,
    readonly streaming = false,
  ) {}
  async *execute(context: QueryContext): AsyncIterable<RelationalRow> {
    const scope = context.resources.child({});
    const reservation = scope.reserve({});
    const seen = new Set<string>();
    let previous: string | undefined;
    let bytes = 0;
    try {
      for await (const row of this.input.execute(context)) {
        context.assertActive();
        const key = relationalKey(Object.values(row));
        if (this.streaming ? previous === key : seen.has(key)) continue;
        if (this.streaming) {
          bytes = key.length * 2 + 80;
          previous = key;
        } else {
          bytes += key.length * 2 + 80;
          seen.add(key);
        }
        reservation.resize({ workingBytes: bytes });
        yield row;
      }
    } finally {
      scope.close();
    }
  }
}
export class StreamingDistinct extends HashDistinct {
  constructor(input: RelationalOperator) {
    super(input, true);
  }
}
export class RelationalFilter implements RelationalOperator {
  constructor(
    readonly input: RelationalOperator,
    readonly query: AggregateQuery,
  ) {}
  async *execute(context: QueryContext): AsyncIterable<RelationalRow> {
    const schema = validateRelational(
      this.query,
      joinSchema(this.query, context.catalog),
      context.limits,
    );
    for await (const row of this.input.execute(context)) {
      context.assertActive();
      if (evaluatePredicate(schema, row, this.query.relational.having!)) yield row;
    }
  }
}

/** Stable bounded max-heap: the root is the worst retained result. */
export class RelationalSort implements RelationalOperator {
  constructor(
    readonly input: RelationalOperator,
    readonly query: AggregateQuery,
  ) {}
  async *execute(context: QueryContext): AsyncIterable<RelationalRow> {
    const scope = context.resources.child({});
    const reservation = scope.reserve({});
    type Item = { row: RelationalRow; sequence: number; bytes: number };
    const heap: Item[] = [];
    let bytes = 0;
    let sequence = 0;
    const compare = (a: Item, b: Item): number => {
      for (const order of this.query.orderBy ?? []) {
        const c = compareIndexScalars(a.row[order.field]!, b.row[order.field]!);
        if (c) return order.direction === "ASC" ? c : -c;
      }
      // Use result values before arrival order so equivalent access paths choose
      // the same Top-K rows when the requested ordering contains ties.
      for (const expression of this.query.relational.select) {
        const comparison = compareIndexScalars(a.row[expression.alias]!, b.row[expression.alias]!);
        if (comparison) return comparison;
      }
      return a.sequence - b.sequence;
    };
    const k = this.query.limit;
    if (k === 0) {
      scope.close();
      return;
    }
    try {
      for await (const row of this.input.execute(context)) {
        context.assertActive();
        const item = { row, sequence: sequence++, bytes: estimateBytes(row) + 96 };
        if (k === undefined) {
          bytes += item.bytes;
          reservation.resize({ workingBytes: bytes });
          heap.push(item);
          continue;
        }
        if (heap.length < k) {
          bytes += item.bytes;
          reservation.resize({ workingBytes: bytes });
          heap.push(item);
          let index = heap.length - 1;
          while (index) {
            const parent = (index - 1) >> 1;
            if (compare(heap[parent]!, item) >= 0) break;
            heap[index] = heap[parent]!;
            index = parent;
          }
          heap[index] = item;
        } else if (compare(item, heap[0]!) < 0) {
          bytes += item.bytes - heap[0]!.bytes;
          reservation.resize({ workingBytes: bytes });
          let index = 0;
          while (index * 2 + 1 < heap.length) {
            let child = index * 2 + 1;
            if (child + 1 < heap.length && compare(heap[child + 1]!, heap[child]!) > 0) child++;
            if (compare(item, heap[child]!) >= 0) break;
            heap[index] = heap[child]!;
            index = child;
          }
          heap[index] = item;
        }
      }
      heap.sort(compare);
      for (const item of heap) {
        context.assertActive();
        yield item.row;
      }
    } finally {
      scope.close();
    }
  }
}
