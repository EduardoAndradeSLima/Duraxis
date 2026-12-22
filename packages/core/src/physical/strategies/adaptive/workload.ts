import type { ResourceScope } from "../../../resources/resource-manager.js";
import type { PhysicalStatisticsSnapshot } from "../../../query/statistics/statistics.types.js";

export interface PhysicalObservations {
  samples: number;
  pointReads: number;
  rangeRows: number;
  writes: number;
  entryBytes: number;
  keyBytes: number;
  valueBytes: number;
  sizeSamples: number;
  cacheHits: number;
  cacheMisses: number;
  pageReads: number;
  readBytes: number;
  lastObservedAt: number;
}

const DECAY_HALF_LIFE_MS = 30 * 60 * 1000;

const initial = (): PhysicalObservations => ({
  samples: 0,
  pointReads: 0,
  rangeRows: 0,
  writes: 0,
  entryBytes: 128,
  keyBytes: 32,
  valueBytes: 96,
  sizeSamples: 0,
  cacheHits: 0,
  cacheMisses: 0,
  pageReads: 0,
  readBytes: 0,
  lastObservedAt: Date.now(),
});

export class PhysicalWorkloads {
  private readonly entries = new Map<string, PhysicalObservations>();
  private readonly held;
  private identity = "";

  public constructor(resources: ResourceScope) {
    this.held = resources.reserve({});
  }

  public bind(identity: string): void {
    if (identity !== this.identity) {
      this.entries.clear();
      this.held.resize({});
      this.identity = identity;
    }
  }

  public observe(
    name: string,
    event: Partial<PhysicalObservations> & { cacheHit?: boolean },
  ): void {
    if (name.length > 160) throw new Error("Physical workload key too long");

    let value = this.entries.get(name);

    if (!value) {
      if (this.entries.size === 256) this.entries.delete(this.entries.keys().next().value!);

      this.held.resize({ workingBytes: (this.entries.size + 1) * 2048 });

      value = initial();

      this.entries.set(name, value);
    }

    const now = Date.now(),
      elapsed = Math.max(0, now - value.lastObservedAt),
      decay = Math.pow(0.5, elapsed / DECAY_HALF_LIFE_MS);

    for (const field of [
      "samples",
      "pointReads",
      "rangeRows",
      "writes",
      "cacheHits",
      "cacheMisses",
      "pageReads",
      "readBytes",
      "sizeSamples",
    ] as const)
      value[field] *= decay;
    value.lastObservedAt = now;

    if (value.samples >= 4096)
      for (const field of [
        "samples",
        "pointReads",
        "rangeRows",
        "writes",
        "cacheHits",
        "cacheMisses",
        "pageReads",
        "readBytes",
        "sizeSamples",
      ] as const)
        value[field] = Math.floor(value[field] / 2);

    if (
      event.pointReads !== undefined ||
      event.rangeRows !== undefined ||
      event.writes !== undefined
    )
      value.samples++;

    if (event.cacheHit === true) value.cacheHits++;
    if (event.cacheHit === false) value.cacheMisses++;

    value.pageReads += event.pageReads ?? 0;
    value.readBytes += event.readBytes ?? 0;

    value.pointReads += event.pointReads ?? 0;
    value.rangeRows += event.rangeRows ?? 0;
    value.writes += event.writes ?? 0;

    if (event.entryBytes !== undefined) {
      for (const field of ["entryBytes", "keyBytes", "valueBytes"] as const)
        if (event[field] !== undefined)
          value[field] =
            value.sizeSamples === 0 ? event[field]! : value[field] * 0.9 + event[field]! * 0.1;

      value.sizeSamples = Math.min(4096, value.sizeSamples + 1);
    }
  }

  public get(name: string): Readonly<PhysicalObservations> {
    return { ...initial(), ...this.entries.get(name) };
  }

  public hasSamples(minimum: number): boolean {
    for (const value of this.entries.values()) {
      const elapsed = Math.max(0, Date.now() - value.lastObservedAt);
      if (value.samples * Math.pow(0.5, elapsed / DECAY_HALF_LIFE_MS) >= minimum) return true;
    }
    return false;
  }

  public snapshot(): PhysicalStatisticsSnapshot["indexes"] {
    return {
      identity: this.identity,
      entries: [...this.entries].map(([name, value]) => [name, { ...value }] as const),
    };
  }

  public restore(value: unknown): void {
    if (!value || typeof value !== "object") return;

    const raw = value as Record<string, unknown>;

    if (
      raw.identity !== this.identity ||
      !Array.isArray(raw.entries) ||
      raw.entries.length > 256 ||
      this.entries.size
    )
      return;

    for (const entry of raw.entries) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== "string" ||
        entry[0].length > 160 ||
        !entry[1] ||
        typeof entry[1] !== "object"
      )
        throw new Error("Invalid physical workload statistics");

      const fields = entry[1] as Partial<PhysicalObservations>;
      const restored = { ...initial(), ...fields };
      const keys = Object.keys(fields).sort().join(),
        currentKeys = Object.keys(initial()).sort().join(),
        legacyKeys = Object.keys(initial())
          .filter((field) => field !== "lastObservedAt")
          .sort()
          .join();

      if (
        (keys !== currentKeys && keys !== legacyKeys) ||
        !Object.values(restored).every(
          (number) => typeof number === "number" && Number.isFinite(number) && number >= 0,
        ) ||
        restored.samples > 4096 ||
        restored.lastObservedAt > Date.now() + 5 * 60 * 1000
      )
        throw new Error("Invalid physical workload bounds");

      this.held.resize({ workingBytes: (this.entries.size + 1) * 2048 });
      this.entries.set(entry[0], {
        ...restored,
        ...(fields.lastObservedAt === undefined
          ? { lastObservedAt: Date.now() - DECAY_HALF_LIFE_MS * 10 }
          : {}),
      });
    }
  }

  public close(): void {
    this.entries.clear();
    this.held.release();
  }
}
