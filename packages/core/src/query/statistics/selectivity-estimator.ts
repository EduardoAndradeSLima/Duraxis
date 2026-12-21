import type { IndexScalar } from "../../catalog/collection-schema-model.js";
import type { QueryPredicate } from "../model/query.js";
import type { CollectionStatistics } from "./statistics.types.js";

export interface SelectivityEstimate {
  readonly fraction: number;
  readonly confidence: number;
}

const canonical = (value: IndexScalar) => (value instanceof Date ? value.toISOString() : value);

export function estimateSelectivity(
  predicate: QueryPredicate | undefined,
  statistics: CollectionStatistics,
): SelectivityEstimate {
  if (!predicate) return { fraction: 1, confidence: statistics.confidence };

  if (predicate.type === "and" || predicate.type === "or") {
    const children = predicate.predicates.map((p) => estimateSelectivity(p, statistics));

    return {
      fraction:
        predicate.type === "and"
          ? Math.min(1, ...children.map((c) => c.fraction))
          : Math.min(
              1,
              children.reduce((n, c) => n + c.fraction, 0),
            ),
      confidence: Math.min(...children.map((c) => c.confidence), 0.5),
    };
  }

  if (predicate.type === "not") {
    const inner = estimateSelectivity(predicate.predicate, statistics);
    return { fraction: Math.max(0, 1 - inner.fraction), confidence: inner.confidence * 0.5 };
  }

  const field = statistics.fields.find((f) => f.field === predicate.field);

  if (!field) return { fraction: 0.5, confidence: 0.1 };

  const equality = (value: IndexScalar): number => {
    if (value === null) return field.nullFraction;

    const entry = field.valueCounts.find((v) => canonical(v.value) === canonical(value));

    return entry
      ? entry.count / Math.max(1, statistics.distributionRecordCount ?? statistics.recordCount)
      : field.distinctValuesExact
        ? 0
        : Math.min(1, 1 / Math.max(1, field.distinctValues));
  };

  if (predicate.type === "isMissing")
    return { fraction: field.missingFraction, confidence: statistics.confidence };

  if (predicate.type === "isNull")
    return { fraction: field.nullFraction, confidence: statistics.confidence };

  if (predicate.type === "in") {
    const values = new Set(predicate.values.map(canonical));

    return {
      fraction: Math.min(
        1,
        [...values].reduce<number>((n, v) => n + equality(v), 0),
      ),
      confidence: statistics.confidence * (field.distinctValuesExact ? 1 : 0.5),
    };
  }

  if (predicate.operator === "eq" || predicate.operator === "ne") {
    const fraction = equality(predicate.value);

    return {
      fraction: predicate.operator === "eq" ? fraction : 1 - fraction,
      confidence: statistics.confidence * (field.distinctValuesExact ? 1 : 0.5),
    };
  }

  return { fraction: 0.5, confidence: Math.min(statistics.confidence, 0.2) };
}
