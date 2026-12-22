import type { ResourceScope } from "../../../resources/resource-manager.js";
import type { PhysicalStatisticsSnapshot } from "../../../query/statistics/statistics.types.js";

interface Observation {
  reads: number;
  requests: number;
  bytes: number;
  decodedBytes: number;
  cacheHits: number;
  fields: readonly string[] | null;
  writes: number;
  writeBytes: number;
  codecMs: number;
  lastObservedAt: number;
}

const DECAY_HALF_LIFE_MS = 30 * 60 * 1000;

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

      value = {
        reads: 0,
        requests: 0,
        bytes: 0,
        decodedBytes: 0,
        cacheHits: 0,
        fields: selected,
        writes: 0,
        writeBytes: 0,
        codecMs: 0,
        lastObservedAt: Date.now(),
      };

      this.entries.set(key, value);
    }

    this.decay(value);

    value.reads++;

    for (const field of ["requests", "bytes", "decodedBytes", "cacheHits"] as const)
      value[field] += Math.max(0, event[field]);
  }

  public observeWrite(entity: string, bytes: number, codecMs: number): void {
    if (entity.length > 64 || !Number.isFinite(bytes) || bytes < 0) return;
    const key = `${entity}:$writes`;
    let value = this.entries.get(key);
    if (!value) {
      if (this.entries.size >= 256) this.entries.delete(this.entries.keys().next().value!);
      this.held.resize({ workingBytes: (this.entries.size + 1) * 4096 });
      value = {
        reads: 0,
        requests: 0,
        bytes: 0,
        decodedBytes: 0,
        cacheHits: 0,
        fields: null,
        writes: 0,
        writeBytes: 0,
        codecMs: 0,
        lastObservedAt: Date.now(),
      };
      this.entries.set(key, value);
    }
    this.decay(value);
    value.writes++;
    value.writeBytes += bytes;
    value.codecMs += Math.max(0, codecMs);
  }

  private decay(value: Observation): void {
    const now = Date.now(),
      elapsed = Math.max(0, now - value.lastObservedAt),
      factor = Math.pow(0.5, elapsed / DECAY_HALF_LIFE_MS);
    for (const field of [
      "reads",
      "requests",
      "bytes",
      "decodedBytes",
      "cacheHits",
      "writes",
      "writeBytes",
      "codecMs",
    ] as const)
      value[field] *= factor;
    value.lastObservedAt = now;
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
    writes: number;
    writeBytes: number;
    codecMs: number;
    groups: readonly { fields: readonly string[] | undefined; weight: number }[];
  } {
    const entries = [...this.entries]
      .filter(([key]) => key.startsWith(`${entity}:`))
      .map(([, value]) => value);

    for (const value of entries) this.decay(value);
    const samples = entries.reduce((sum, value) => sum + value.reads, 0);

    return {
      samples,
      confidence: Math.min(0.95, samples / 128),
      writes: entries.reduce((sum, value) => sum + value.writes, 0),
      writeBytes: entries.reduce((sum, value) => sum + value.writeBytes, 0),
      codecMs: entries.reduce((sum, value) => sum + value.codecMs, 0),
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

      const value = entry[1] as Partial<Observation>;
      const restored = {
        reads: 0,
        requests: 0,
        bytes: 0,
        decodedBytes: 0,
        cacheHits: 0,
        fields: null,
        writes: 0,
        writeBytes: 0,
        codecMs: 0,
        lastObservedAt: Date.now() - DECAY_HALF_LIFE_MS * 10,
        ...value,
      } as Observation;
      const keys = Object.keys(value).sort().join(),
        legacyKeys = "bytes,cacheHits,decodedBytes,fields,reads,requests",
        currentKeys = Object.keys(restored).sort().join();

      if (
        (keys !== legacyKeys && keys !== currentKeys) ||
        (restored.fields !== null &&
          (!Array.isArray(restored.fields) ||
            restored.fields.length > 16 ||
            restored.fields.some((field) => typeof field !== "string" || field.length > 64))) ||
        ![
          restored.reads,
          restored.requests,
          restored.bytes,
          restored.decodedBytes,
          restored.cacheHits,
          restored.writes,
          restored.writeBytes,
          restored.codecMs,
          restored.lastObservedAt,
        ].every((number) => Number.isFinite(number) && number >= 0) ||
        restored.reads > 4096 ||
        restored.lastObservedAt > Date.now() + 5 * 60 * 1000
      )
        throw new Error("Invalid physical record workload bounds");

      this.held.resize({ workingBytes: (this.entries.size + 1) * 4096 });
      this.entries.set(entry[0], restored);
    }
  }

  public close(): void {
    this.clear();
    this.held.release();
  }
}
