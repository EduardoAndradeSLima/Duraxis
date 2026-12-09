import {
  estimateBytes,
  ResourceExhaustedError,
  ResourceScope,
  type ResourceReservation,
} from "../../resources/resource-manager.js";
import type { CollectionStatistics, FieldStatistics } from "./statistics.types.js";

function finite(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

export class StatisticsCatalog {
  private readonly entries = new Map<string, { value: CollectionStatistics; bytes: number }>();
  private readonly reservation: ResourceReservation;
  private bytes = 0;

  public constructor(
    private readonly resources: ResourceScope,
    private readonly maximumBytes = 1024 * 1024,
  ) {
    this.reservation = resources.reserve({});
  }

  public set(statistics: CollectionStatistics): void {
    let bytes = estimateBytes(statistics, this.maximumBytes, 16);
    const value = structuredClone(statistics);

    if (
      typeof value.collection !== "string" ||
      !value.collection ||
      typeof value.generation !== "string" ||
      typeof value.schemaSignature !== "string" ||
      ![value.recordCount, value.sampleSize].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      ![value.totalRecordBytes, value.averageRecordBytes, value.confidence].every(finite) ||
      value.confidence > 1 ||
      [
        value.analyzedAt,
        value.mutationCount,
        value.revision,
        value.distributionRecordCount,
        value.recordCountLowerBound,
        value.recordCountUpperBound,
      ].some((n) => n !== undefined && (!Number.isSafeInteger(n) || n < 0)) ||
      (value.recordCountExact !== undefined && typeof value.recordCountExact !== "boolean") ||
      (value.recordCountExact !== false && value.sampleSize > value.recordCount) ||
      !Array.isArray(value.fields) ||
      !Array.isArray(value.indexes) ||
      value.fields.length > 256 ||
      value.indexes.length > 128 ||
      new Set(value.fields.map((f) => f.field)).size !== value.fields.length ||
      new Set(value.indexes.map((i) => i.index)).size !== value.indexes.length ||
      value.fields.some(
        (f) =>
          typeof f.field !== "string" ||
          ![f.averageBytes, f.nullFraction, f.missingFraction, f.distinctValues].every(finite) ||
          f.nullFraction + f.missingFraction > 1 ||
          typeof f.distinctValuesExact !== "boolean" ||
          !Array.isArray(f.valueCounts) ||
          f.valueCounts.some(
            (v: FieldStatistics["valueCounts"][number]) =>
              !Number.isSafeInteger(v.count) ||
              v.count < 0 ||
              v.count > value.recordCount ||
              !(
                v.value === null ||
                typeof v.value === "string" ||
                typeof v.value === "boolean" ||
                (typeof v.value === "number" && Number.isFinite(v.value)) ||
                (v.value instanceof Date && Number.isFinite(v.value.getTime()))
              ),
          ),
      ) ||
      value.indexes.some(
        (i) =>
          typeof i.index !== "string" ||
          ![i.entryCount, i.averageEntryBytes].every(finite) ||
          !Array.isArray(i.distinctPrefixes) ||
          !i.distinctPrefixes.every(finite) ||
          !Array.isArray(i.distinctPrefixesExact) ||
          i.distinctPrefixesExact.length !== i.distinctPrefixes.length ||
          !i.distinctPrefixesExact.every((v: boolean) => typeof v === "boolean"),
      )
    )
      throw new TypeError("Invalid query statistics");

    const captured = {
      ...value,
      fields: value.fields.map((field: FieldStatistics) => ({
        ...field,
        valueCounts: field.valueCounts.map((entry) => ({
          ...entry,
          value: entry.value instanceof Date ? entry.value.toISOString() : entry.value,
        })),
      })),
    };

    bytes = Math.max(bytes, estimateBytes(captured, this.maximumBytes, 16)) + 512;

    if (bytes > this.maximumBytes)
      throw new ResourceExhaustedError("statisticsBytes", this.maximumBytes);

    const previous = this.entries.get(value.collection);
    const evicted: string[] = [];

    let nextBytes = this.bytes - (previous?.bytes ?? 0) + bytes;

    for (const [name, entry] of this.entries) {
      if (nextBytes <= this.maximumBytes) break;
      if (name === value.collection) continue;

      evicted.push(name);
      nextBytes -= entry.bytes;
    }

    this.reservation.resize({ workingBytes: nextBytes });

    for (const name of evicted) this.entries.delete(name);

    this.entries.delete(value.collection);
    this.entries.set(value.collection, { value: freeze(captured), bytes });

    this.bytes = nextBytes;
  }

  public get(collection: string): CollectionStatistics | undefined {
    return this.entries.get(collection)?.value;
  }

  public values(): readonly CollectionStatistics[] {
    return [...this.entries.values()].map((e) => e.value);
  }

  public delete(collection: string): boolean {
    const entry = this.entries.get(collection);

    if (!entry) return false;

    this.reservation.resize({ workingBytes: this.bytes - entry.bytes });
    this.entries.delete(collection);

    this.bytes -= entry.bytes;

    return true;
  }

  public clear(): void {
    this.entries.clear();
    this.bytes = 0;
    this.reservation.resize({});
  }
}
