import type {
  PersistedStatistics,
  PhysicalStatisticsSnapshot,
} from "../../../query/statistics/statistics.types.js";
import { sha256 } from "../../../integrity/integrity.js";

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const number = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export function compactStatistics(entries: readonly PersistedStatistics[]) {
  return entries.map((entry) => ({
    ...Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined)),
    schemaSignature: sha256(Buffer.from(entry.schemaSignature)),
    indexes: entry.indexes.map((index) => ({
      ...index,
      distinctPrefixesExact: index.distinctPrefixes.map(() => false),
    })),
    fields: entry.fields.map((field) => ({
      ...field,
      distinctValuesExact: false,
      valueCounts: [],
    })),
  }));
}

export function decodeStatisticsEntries(value: unknown): readonly PersistedStatistics[] {
  if (!Array.isArray(value) || value.length > 1024)
    throw new Error("Invalid statistics metadata entries");
  return value.filter(isPersistedStatistics);
}

export function compactStatisticsEntries(value: unknown): readonly PersistedStatistics[] {
  if (!Array.isArray(value) || value.length > 1024)
    throw new Error("Invalid statistics metadata entries");
  return value.filter(isPersistedStatistics);
}

export function validatePhysicalStatistics(
  value: unknown,
): asserts value is PhysicalStatisticsSnapshot {
  if (!record(value) || !record(value.indexes) || !Array.isArray(value.records))
    throw new Error("Invalid physical statistics snapshot");
  const indexes = value.indexes;
  if (
    typeof indexes.identity !== "string" ||
    !Array.isArray(indexes.entries) ||
    indexes.entries.length > 256 ||
    value.records.length > 256
  )
    throw new Error("Invalid physical statistics snapshot");
  for (const entry of indexes.entries) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== "string" ||
      !isPhysicalPageObservation(entry[1])
    )
      throw new Error("Invalid physical statistics snapshot");
  }
  for (const entry of value.records) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== "string" ||
      !isPhysicalRecordObservation(entry[1])
    )
      throw new Error("Invalid physical statistics snapshot");
  }
}

export function validateStatisticsMetadata(value: unknown): asserts value is {
  entries: readonly PersistedStatistics[];
  physical: PhysicalStatisticsSnapshot | null;
} {
  if (!record(value) || !Array.isArray(value.entries) || value.entries.length > 1024)
    throw new Error("Invalid statistics metadata");
  decodeStatisticsEntries(value.entries);
  if (value.physical !== null) validatePhysicalStatistics(value.physical);
}

function isPersistedStatistics(value: unknown): value is PersistedStatistics {
  if (
    !record(value) ||
    typeof value.collection !== "string" ||
    typeof value.schemaSignature !== "string" ||
    typeof value.generation !== "string" ||
    !value.generation ||
    !number(value.recordCount) ||
    !Number.isSafeInteger(value.recordCount) ||
    !number(value.averageRecordBytes) ||
    !number(value.totalRecordBytes) ||
    !number(value.sampleSize) ||
    !Number.isSafeInteger(value.sampleSize) ||
    !number(value.confidence) ||
    value.confidence > 1 ||
    !Array.isArray(value.fields) ||
    value.fields.length > 256 ||
    !Array.isArray(value.indexes) ||
    value.indexes.length > 128 ||
    !record(value.lifecycle) ||
    !number(value.lifecycle.baseConfidence) ||
    value.lifecycle.baseConfidence > 1 ||
    typeof value.lifecycle.baseExact !== "boolean" ||
    typeof value.lifecycle.unknown !== "boolean" ||
    ![value.lifecycle.mutations, value.lifecycle.puts, value.lifecycle.deletes].every(
      (entry) => number(entry) && Number.isSafeInteger(entry),
    ) ||
    (value.lifecycle.puts as number) + (value.lifecycle.deletes as number) >
      (value.lifecycle.mutations as number) ||
    (!value.lifecycle.unknown &&
      (value.lifecycle.puts as number) + (value.lifecycle.deletes as number) !==
        value.lifecycle.mutations) ||
    !number(value.analyzedAt) ||
    !Number.isSafeInteger(value.analyzedAt) ||
    !number(value.mutationCount) ||
    !Number.isSafeInteger(value.mutationCount) ||
    !number(value.revision) ||
    !Number.isSafeInteger(value.revision) ||
    typeof value.analyzedGeneration !== "string" ||
    !value.analyzedGeneration ||
    typeof value.recordCountExact !== "boolean" ||
    value.mutationCount !== value.lifecycle.mutations
  )
    return false;

  return (
    value.fields.every(
      (field) =>
        record(field) &&
        typeof field.field === "string" &&
        typeof field.distinctValuesExact === "boolean" &&
        Array.isArray(field.valueCounts) &&
        field.valueCounts.every(
          (count) =>
            record(count) &&
            (typeof count.value === "string" ||
              typeof count.value === "number" ||
              typeof count.value === "boolean" ||
              count.value === null) &&
            number(count.count),
        ) &&
        number(field.averageBytes) &&
        number(field.nullFraction) &&
        field.nullFraction <= 1 &&
        number(field.missingFraction) &&
        field.missingFraction <= 1 &&
        field.nullFraction + field.missingFraction <= 1 &&
        number(field.distinctValues),
    ) &&
    value.indexes.every(
      (index) =>
        record(index) &&
        typeof index.index === "string" &&
        number(index.entryCount) &&
        number(index.averageEntryBytes) &&
        Array.isArray(index.distinctPrefixes) &&
        index.distinctPrefixes.length <= 64 &&
        index.distinctPrefixes.every(number) &&
        Array.isArray(index.distinctPrefixesExact) &&
        index.distinctPrefixesExact.length === index.distinctPrefixes.length &&
        index.distinctPrefixesExact.every((exact) => typeof exact === "boolean"),
    )
  );
}

function isPhysicalPageObservation(value: unknown): boolean {
  return (
    record(value) &&
    [
      "samples",
      "pointReads",
      "rangeRows",
      "writes",
      "entryBytes",
      "keyBytes",
      "valueBytes",
      "sizeSamples",
      "cacheHits",
      "cacheMisses",
      "pageReads",
      "readBytes",
    ].every((key) => number(value[key]))
  );
}

function isPhysicalRecordObservation(value: unknown): boolean {
  return (
    record(value) &&
    ["reads", "requests", "bytes", "decodedBytes", "cacheHits"].every((key) =>
      number(value[key]),
    ) &&
    (value.fields === null ||
      (Array.isArray(value.fields) && value.fields.every((field) => typeof field === "string")))
  );
}
