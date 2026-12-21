import type { IndexScalar } from "../../catalog/collection-schema-model.js";
import { compareIndexScalars, encodeScalar } from "../../indexes/index-key.js";
import type { AggregateFunction } from "../model/relational.js";

export interface AggregateKernel<TInput, TState, TResult> {
  initialize(): TState;
  accumulate(state: TState, value: TInput): void;
  merge(target: TState, source: TState): void;
  finalize(state: TState): TResult;
}

export interface AggregateState {
  count: number;
  sum: number;
  correction: number;
  extreme: IndexScalar;
  distinct?: Set<string>;
}

function increment(state: AggregateState, count = 1): void {
  const next = state.count + count;
  if (!Number.isSafeInteger(next)) throw new RangeError("Unsafe aggregate count");
  state.count = next;
}

function add(state: AggregateState, value: number): void {
  const next = state.sum + value;

  state.correction +=
    Math.abs(state.sum) >= Math.abs(value) ? state.sum - next + value : value - next + state.sum;

  state.sum = next;
  if (!Number.isFinite(next) || !Number.isFinite(state.correction))
    throw new RangeError("Aggregate numeric overflow");
}

export function aggregateKernel(
  fn: AggregateFunction,
): AggregateKernel<IndexScalar | undefined, AggregateState, IndexScalar> {
  const accumulate = (state: AggregateState, value: IndexScalar | undefined): void => {
    if (value == null) return;

    if (fn === "countDistinct") {
      const key = Buffer.from(encodeScalar(value)).toString("hex");
      if (state.distinct!.has(key)) return;
      state.distinct!.add(key);
    }

    increment(state);

    if (fn === "sum" || fn === "avg") {
      if (typeof value !== "number" || !Number.isFinite(value))
        throw new TypeError("Numeric aggregate requires finite numbers");

      add(state, value);
    }

    if (fn === "min" || fn === "max") {
      const comparison = state.extreme === null ? 0 : compareIndexScalars(value, state.extreme);

      if (state.extreme === null || (fn === "min" ? comparison < 0 : comparison > 0))
        state.extreme = value;
    }
  };

  return {
    initialize: () => ({
      count: 0,
      sum: 0,
      correction: 0,
      extreme: null,
      ...(fn === "countDistinct" ? { distinct: new Set<string>() } : {}),
    }),
    accumulate,
    merge(target, source) {
      if (fn === "countDistinct") {
        for (const value of source.distinct!)
          if (!target.distinct!.has(value)) {
            target.distinct!.add(value);

            increment(target);
          }
      } else {
        increment(target, source.count);

        if (fn === "sum" || fn === "avg") {
          add(target, source.sum);
          add(target, source.correction);
        }

        if (
          source.extreme !== null &&
          (target.extreme === null ||
            (fn === "min"
              ? compareIndexScalars(source.extreme, target.extreme) < 0
              : compareIndexScalars(source.extreme, target.extreme) > 0))
        )
          target.extreme = source.extreme;
      }
    },
    finalize(state) {
      if (fn === "count" || fn === "countDistinct") return state.count;

      if (!state.count) return null;

      if (fn === "min" || fn === "max") return state.extreme;

      const result = (state.sum + state.correction) / (fn === "avg" ? state.count : 1);

      if (!Number.isFinite(result)) throw new RangeError("Aggregate numeric overflow");

      return result;
    },
  };
}
