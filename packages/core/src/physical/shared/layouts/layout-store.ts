import { storedSchema } from "../../../security/encrypted-document.js";
import type { StorageDriver } from "@duraxis/storage";
import type { CollectionDefinition } from "../../../catalog/collection-schema-model.js";
import { normalizeCollection } from "../../../catalog/collection-schema-model.js";
import { estimateBytes, type ResourceScope } from "../../../resources/resource-manager.js";
import { tracksPendingRead } from "../../../resources/traversal-budget.js";
import type { LayoutCodec } from "../../contracts/physical-codec.js";
import { sha256 } from "../../../integrity/integrity.js";

export interface LayoutStoreReferences {
  layoutKey(identity: string): string;
  validateLayoutKey(reference: string): string;
}

export class PhysicalLayoutStore {
  private hits = 0;
  private misses = 0;
  private closed = false;
  private cacheBytes = 0;
  private readonly cache = new Map<string, { layout: unknown; bytes: number }>();
  private readonly reservation;
  private readonly maximumCacheBytes: number;
  private readonly maximumLayoutBytes: number;

  public constructor(
    private readonly storage: StorageDriver,
    private readonly references: LayoutStoreReferences,
    private readonly resources: ResourceScope,
    private readonly codec: LayoutCodec,
    options: { cacheBytes?: number; layoutBytes?: number } = {},
  ) {
    this.maximumCacheBytes = options.cacheBytes ?? 4 * 1024 * 1024;
    this.maximumLayoutBytes = options.layoutBytes ?? 1024 * 1024;

    if (
      !Number.isSafeInteger(this.maximumCacheBytes) ||
      this.maximumCacheBytes < 0 ||
      !Number.isSafeInteger(this.maximumLayoutBytes) ||
      this.maximumLayoutBytes < 1
    )
      throw new Error("Invalid physical layout limits");

    this.reservation = resources.reserve({});
  }

  public metrics() {
    return {
      hits: this.hits,
      misses: this.misses,
      entries: this.cache.size,
      bytes: this.cacheBytes,
    };
  }

  public close(): void {
    this.closed = true;
    this.cache.clear();
    this.cacheBytes = 0;
    this.reservation.release();
  }

  private remember(reference: string, layout: unknown): void {
    const bytes = estimateBytes(layout) + reference.length * 2 + 128;

    if (bytes > this.maximumCacheBytes || this.cache.has(reference)) return;

    while (this.cacheBytes + bytes > this.maximumCacheBytes) {
      const oldest = this.cache.keys().next().value!;
      this.cacheBytes -= this.cache.get(oldest)!.bytes;
      this.cache.delete(oldest);
    }

    this.reservation.resize({ workingBytes: this.cacheBytes });
    this.reservation.resize({ workingBytes: this.cacheBytes + bytes });

    this.cache.set(reference, { layout, bytes });
    this.cacheBytes += bytes;
  }

  public async load(
    reference: string,
    signal?: AbortSignal,
    source = this.storage,
    resources = this.resources,
  ): Promise<unknown> {
    this.active(signal);

    const identity = this.references.validateLayoutKey(reference),
      cached = this.cache.get(reference);

    if (cached) {
      this.hits = Math.min(Number.MAX_SAFE_INTEGER, this.hits + 1);
      this.cache.delete(reference);
      this.cache.set(reference, cached);

      return cached.layout;
    }

    this.misses = Math.min(Number.MAX_SAFE_INTEGER, this.misses + 1);

    // The traversal holds its read reservation until the driver settles, even after cancellation.
    const pending = tracksPendingRead(source, resources) ? {} : { pendingOperations: 1 };
    const lease = resources.reserve({
      ...pending,
      workingBytes: this.maximumLayoutBytes * 2,
    });

    try {
      const stored = await source.get(reference, {
        maxBytes: this.maximumLayoutBytes,
        signal,
      });

      this.active(signal);

      if (!stored) throw new Error("Missing physical entity layout");

      lease.resize({ ...pending, workingBytes: stored.data.length * 8 });

      if (sha256(stored.data) !== identity)
        throw new Error("Physical layout integrity check failed");
      const layout = this.codec.decode(stored.data);
      if (this.codec.identity(layout) !== identity)
        throw new Error("Physical layout identity mismatch");

      this.remember(reference, layout);

      return layout;
    } finally {
      lease.release();
    }
  }

  public async prepare(
    schema: CollectionDefinition,
    previousReference?: string,
    policy?: "compact" | "grouped" | "selective",
    signal?: AbortSignal,
    resources = this.resources,
  ): Promise<{ reference: string; layout: unknown }> {
    this.active(signal);

    const normalized = storedSchema(normalizeCollection(schema)),
      previous = previousReference
        ? await this.load(previousReference, signal, this.storage, resources)
        : undefined;

    if (previous && this.codec.describe(previous).entity !== normalized.name)
      throw new Error("APSE entity layout binding mismatch");

    const unchanged =
      previous &&
      (!policy || policy === this.codec.describe(previous).recordPolicy) &&
      this.codec.isCompatible(previous, normalized);

    if (unchanged) return { reference: previousReference!, layout: previous };

    const lease = resources.reserve({
      pendingOperations: 1,
      workingBytes: this.maximumLayoutBytes * 8,
    });

    try {
      const layout = this.codec.compile(normalized, previous, policy),
        bytes = this.codec.encode(layout),
        reference = this.references.layoutKey(this.codec.identity(layout));

      if (bytes.byteLength > this.maximumLayoutBytes)
        throw new Error("Physical layout exceeds configured byte limit");

      lease.resize({ pendingOperations: 1, workingBytes: bytes.length * 8 });

      this.active(signal);

      let verifyExisting = false;

      try {
        verifyExisting = !(
          await this.storage.put(reference, bytes, { condition: { type: "if-absent" } })
        ).success;
      } catch (error) {
        let stored;

        try {
          stored = await this.storage.get(reference, { maxBytes: this.maximumLayoutBytes, signal });
        } catch {
          throw error;
        }

        if (!stored || !Buffer.from(stored.data).equals(bytes)) throw error;
      }

      if (verifyExisting) {
        const stored = await this.storage.get(reference, {
          maxBytes: this.maximumLayoutBytes,
          signal,
        });

        if (!stored || !Buffer.from(stored.data).equals(bytes))
          throw new Error("APSE immutable layout collision");

        if (sha256(stored.data) !== sha256(bytes))
          throw new Error("Physical layout integrity check failed");
      }

      this.active(signal);
      this.remember(reference, layout);

      return { reference, layout };
    } finally {
      lease.release();
    }
  }

  public async prepareCatalog(
    before: ReadonlyMap<string, string>,
    beforeCatalog: ReadonlyMap<string, CollectionDefinition>,
    afterCatalog: ReadonlyMap<string, CollectionDefinition>,
    options: {
      recreated?: ReadonlySet<string>;
      policy?: "compact" | "grouped" | "selective";
      signal?: AbortSignal;
    } = {},
  ): Promise<ReadonlyMap<string, string>> {
    this.active(options.signal);

    for (const name of beforeCatalog.keys())
      if (!before.has(name)) throw new Error("Missing APSE published layout binding");

    for (const name of before.keys())
      if (!beforeCatalog.has(name)) throw new Error("Undeclared APSE published layout binding");

    const next = new Map<string, string>();

    for (const [name, schema] of afterCatalog) {
      if (name !== schema.name) throw new Error("APSE collection catalog name mismatch");

      const previous =
        beforeCatalog.has(name) && !options.recreated?.has(name) ? before.get(name) : undefined;

      const prepared = await this.prepare(schema, previous, options.policy, options.signal);

      next.set(name, prepared.reference);
    }

    return next;
  }

  private active(signal?: AbortSignal): void {
    signal?.throwIfAborted();
    if (this.closed) throw new Error("APSE layout store closed");
  }
}
