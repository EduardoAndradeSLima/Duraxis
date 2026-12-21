import type { ResourceScope } from "../../../resources/resource-manager.js";
import type { PhysicalStatisticsSnapshot } from "../../../query/statistics/statistics.types.js";

interface Observation {
  reads: number;
  requests: number;
  bytes: number;
  decodedBytes: number;
  cacheHits: number;
  fields: readonly string[] | null;
}

export class RecordWorkloads {
  private readonly entries = new Map<string, Observation>();
  private readonly held;

  public constructor(scope: ResourceScope) {
    this.held = scope.reserve({});
  }

  public clear(): void {
    this.entries.clear();
    this.held.resize({});
  }

  public observe(
    entity: string,
    fields: readonly string[] | undefined,
    event: { requests: number; bytes: number; decodedBytes: number; cacheHits: number },
  ): void {
    if (
      entity.length > 64 ||
      (fields && (fields.length > 16 || fields.some((field) => field.length > 64)))
    )
      return;

    const selected = fields ? [...new Set(fields)].sort() : null,
      key = `${entity}:${selected?.join(",") ?? "*"}`;

    let value = this.entries.get(key);

    if (!value) {
      if (this.entries.size >= 256) this.entries.delete(this.entries.keys().next().value!);

      this.held.resize({ workingBytes: (this.entries.size + 1) * 4096 });

      value = { reads: 0, requests: 0, bytes: 0, decodedBytes: 0, cacheHits: 0, fields: selected };

      this.entries.set(key, value);
    }

    if (value.reads >= 4096)
      for (const field of ["reads", "requests", "bytes", "decodedBytes", "cacheHits"] as const)
        value[field] /= 2;

    value.reads++;

    for (const field of ["requests", "bytes", "decodedBytes", "cacheHits"] as const)
      value[field] += Math.max(0, event[field]);
  }

  public snapshot(): PhysicalStatisticsSnapshot["records"] {
    return [...this.entries].map(
      ([key, value]) =>
        [key, { ...value, fields: value.fields ? [...value.fields] : null }] as const,
    );
  }

  public workload(entity: string): {
    samples: number;
    confidence: number;
    groups: readonly { fields: readonly string[] | undefined; weight: number }[];
  } {
    const entries = [...this.entries]
      .filter(([key]) => key.startsWith(`${entity}:`))
      .map(([, value]) => value);

    const samples = entries.reduce((sum, value) => sum + value.reads, 0);

    return {
      samples,
      confidence: Math.min(0.95, samples / 128),
      groups: entries.map((value) => ({
        fields: value.fields ?? undefined,
        weight: value.reads / Math.max(1, samples),
      })),
    };
  }

  public restore(raw: unknown): void {
    if (!Array.isArray(raw) || raw.length > 256)
      throw new Error("Invalid physical record workload");

    if (this.entries.size) return;

    for (const entry of raw) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== "string" ||
        entry[0].length > 1200 ||
        !entry[1] ||
        typeof entry[1] !== "object"
      )
        throw new Error("Invalid physical record workload entry");

      const value = entry[1] as Observation;

      if (
        Object.keys(value).sort().join() !== "bytes,cacheHits,decodedBytes,fields,reads,requests" ||
        (value.fields !== null &&
          (!Array.isArray(value.fields) ||
            value.fields.length > 16 ||
            value.fields.some((field) => typeof field !== "string" || field.length > 64))) ||
        ![value.reads, value.requests, value.bytes, value.decodedBytes, value.cacheHits].every(
          (number) => Number.isFinite(number) && number >= 0,
        ) ||
        value.reads > 4096
      )
        throw new Error("Invalid physical record workload bounds");

      this.held.resize({ workingBytes: (this.entries.size + 1) * 4096 });
      this.entries.set(entry[0], { ...value });
    }
  }

  public close(): void {
    this.clear();
    this.held.release();
  }
}
