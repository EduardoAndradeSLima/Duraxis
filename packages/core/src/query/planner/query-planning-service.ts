import type { ResourceScope } from "../../resources/resource-manager.js";
import type { QueryContext } from "../context/query-context.js";
import type { LogicalQuery } from "../model/query.js";
import { StatisticsCatalog } from "../statistics/statistics-catalog.js";
import type { CollectionStatistics } from "../statistics/statistics.types.js";
import { CostBasedPlanner } from "./cost-based-planner.js";
import { resolveOptimizerOptions, type OptimizerOptions } from "./optimizer-options.js";
import { planningContext } from "./query-planner.js";
import type { PhysicalPlan } from "./physical-plan.js";
import { RuleBasedPlanner } from "./rule-based-planner.js";
import { RecordMaterializer } from "../context/record-materializer.js";
import { entityCoverage } from "./entity-coverage.js";
import {
  collectionSchemaSignature,
  parseRecordKey,
  type CollectionDefinition,
} from "../../catalog/collection-schema-model.js";
import type { PendingWrite } from "../../transactions/transaction.js";
import type { MetadataStorageStrategy } from "../../physical/contracts/metadata-storage-strategy.js";
import { ResourceExhaustedError } from "../../resources/resource-manager.js";
import { estimateMaterialization } from "./materialization-estimate.js";

export class QueryPlanningService {
  public readonly options;
  public analysisRevision = 0;
  private readonly statistics: StatisticsCatalog;
  private readonly planner = new CostBasedPlanner();
  private readonly baseline = new RuleBasedPlanner();
  private readonly materializer: RecordMaterializer;
  private readonly lifecycle = new Map<
    string,
    {
      generation: string;
      mutations: number;
      puts: number;
      deletes: number;
      analyzedAt: number;
      revision: number;
      unknown: boolean;
    }
  >();

  private readonly metadata: () => Pick<
    MetadataStorageStrategy,
    "encodeStatistics" | "decodeStatistics"
  >;

  public constructor(
    options: OptimizerOptions | undefined,
    resources: ResourceScope,
    automatic: "memory" | "disk" | "s3" | undefined,
    metadata: () => Pick<MetadataStorageStrategy, "encodeStatistics" | "decodeStatistics">,
  ) {
    if (!metadata) throw new Error("Missing physical metadata storage context");
    this.metadata = metadata;
    this.options = resolveOptimizerOptions(options, automatic);
    this.statistics = new StatisticsCatalog(resources, this.options.maxStatisticsBytes);
    this.materializer = new RecordMaterializer(this.options, resources);
  }

  public setStatistics(statistics: CollectionStatistics): void {
    this.statistics.set(statistics);

    this.lifecycle.set(statistics.collection, {
      generation: statistics.generation,
      mutations: statistics.mutationCount ?? 0,
      puts: 0,
      deletes: 0,
      analyzedAt: statistics.analyzedAt ?? Date.now(),
      revision: statistics.revision ?? 0,
      unknown:
        (statistics.mutationCount ?? 0) > 0 ||
        (statistics.analyzedGeneration !== undefined &&
          statistics.analyzedGeneration !== statistics.generation),
    });

    for (const name of this.lifecycle.keys())
      if (!this.statistics.get(name)) this.lifecycle.delete(name);
  }

  public restore(
    bytes: Uint8Array,
    catalog: ReadonlyMap<string, CollectionDefinition>,
    generation: string,
  ): number {
    const decoded = this.metadata().decodeStatistics(bytes, catalog);
    let restored = 0;

    for (const statistics of decoded) {
      if (this.statistics.get(statistics.collection) || statistics.generation !== generation)
        continue;

      try {
        const saved = statistics.lifecycle;

        this.setStatistics({
          ...statistics,
          generation: statistics.analyzedGeneration,
          confidence: saved.baseConfidence,
          recordCountExact: saved.baseExact,
        });

        const state = this.lifecycle.get(statistics.collection)!;
        state.mutations = saved.mutations;
        state.puts = saved.puts;
        state.deletes = saved.deletes;
        state.revision = statistics.revision;
        state.analyzedAt = statistics.analyzedAt;
        state.unknown = saved.unknown;
        state.generation = generation;
        restored++;
      } catch (error) {
        if (!(
          error instanceof ResourceExhaustedError ||
          error instanceof TypeError ||
          error instanceof RangeError
        ))
          throw error;
      }
    }

    return restored;
  }

  public serialize(): Uint8Array {
    return this.metadata().encodeStatistics(
      this.statistics.values().map((s) => {
        const state = this.lifecycle.get(s.collection)!;

        return {
          ...s,
          analyzedGeneration: s.generation,
          generation: state.generation,
          mutationCount: state.mutations,
          revision: state.revision,
          analyzedAt: state.analyzedAt,
          recordCountExact: s.recordCountExact === true && !state.mutations && !state.unknown,
          recordCountLowerBound: undefined,
          recordCountUpperBound: undefined,
          confidence: this.effectiveConfidence(s, state, state.unknown),
          lifecycle: {
            baseConfidence: s.confidence,
            baseExact: s.recordCountExact === true,
            mutations: state.mutations,
            puts: state.puts,
            deletes: state.deletes,
            unknown: state.unknown,
          },
        };
      }),
    );
  }

  public observeCommit(
    baseGeneration: string,
    generation: string,
    writes: ReadonlyMap<string, PendingWrite>,
    changedCollections: Iterable<string> = [],
  ): void {
    this.analysisRevision++;
    for (const state of this.lifecycle.values()) {
      if (state.generation !== baseGeneration) state.unknown = true;

      state.generation = generation;
    }

    for (const [key, write] of writes) {
      const parsed = parseRecordKey(key);
      const state = parsed && this.lifecycle.get(parsed.collection);

      if (!state) continue;

      state.mutations++;
      state.revision++;

      if (write.type === "delete") state.deletes++;
      else state.puts++;
    }

    for (const name of changedCollections) {
      const state = this.lifecycle.get(name);

      if (!state) continue;

      this.statistics.delete(name);
      this.lifecycle.delete(name);
    }
  }

  public needsRefresh(collection: string): boolean {
    const statistics = this.statistics.get(collection),
      state = this.lifecycle.get(collection);

    return (
      !statistics ||
      !state ||
      Date.now() - state.analyzedAt >= this.options.statistics.maxAgeMs ||
      state.unknown ||
      state.mutations / Math.max(1, statistics.recordCount) >=
        this.options.statistics.mutationFraction ||
      this.effectiveConfidence(statistics, state, state.unknown) < 0.4
    );
  }

  private effectiveConfidence(
    statistics: CollectionStatistics,
    state: { mutations: number; analyzedAt: number },
    unknown: boolean,
  ): number {
    const age = Math.max(
      0,
      Math.floor((Date.now() - state.analyzedAt) / this.options.statistics.maxAgeMs),
    );

    return (
      (statistics.confidence / (1 + (2 * state.mutations) / Math.max(1, statistics.recordCount))) *
      Math.pow(0.8, age) *
      (unknown ? 0.5 : 1)
    );
  }

  private capturedStatistics(
    query: LogicalQuery,
    context: QueryContext,
  ): CollectionStatistics | undefined {
    const statistics = this.statistics.get(query.collection),
      state = this.lifecycle.get(query.collection);

    if (
      !statistics ||
      !state ||
      statistics.schemaSignature !==
        collectionSchemaSignature(context.catalog.get(query.collection))
    )
      return undefined;

    if (state.unknown) return undefined;

    const lower = Math.max(0, statistics.recordCount - state.deletes),
      upper = statistics.recordCount + state.puts;

    const unknown = state.unknown || state.generation !== context.snapshot.manifest.transactionId;
    const confidence = this.effectiveConfidence(statistics, state, unknown);
    const bounded = statistics.recordCountExact === true && !unknown;

    return Object.freeze({
      ...statistics,
      generation: state.generation,
      analyzedGeneration: statistics.generation,
      distributionRecordCount: statistics.recordCount,
      recordCount: state.mutations ? Math.round((lower + upper) / 2) : statistics.recordCount,
      recordCountLowerBound: bounded ? lower : undefined,
      recordCountUpperBound: bounded ? upper : undefined,
      recordCountExact: statistics.recordCountExact === true && !state.mutations && !unknown,
      mutationCount: state.mutations,
      revision: state.revision,
      confidence,
    });
  }

  public close(): void {
    this.statistics.clear();
    this.materializer.close();
    this.lifecycle.clear();
  }

  private prepare(
    query: LogicalQuery,
    context: QueryContext,
    statistics?: CollectionStatistics,
    collections?: ReadonlyMap<string, CollectionStatistics>,
  ): CollectionStatistics | undefined {
    const compatible =
      statistics?.collection === query.collection &&
      statistics.generation === context.snapshot.manifest.transactionId &&
      statistics.confidence >= 0.25 &&
      statistics.schemaSignature ===
        collectionSchemaSignature(context.catalog.get(query.collection))
        ? statistics
        : undefined;

    const available = new Map(collections);

    if (!collections)
      for (const join of query.joins ?? []) {
        if (join.collection === query.collection || available.has(join.collection)) continue;

        const target = this.capturedStatistics({ collection: join.collection }, context);

        if (target) available.set(join.collection, target);
      }

    for (const [name, candidate] of available)
      if (
        candidate.collection !== name ||
        candidate.schemaSignature !== collectionSchemaSignature(context.catalog.get(name)) ||
        candidate.generation !== context.snapshot.manifest.transactionId ||
        candidate.confidence < 0.25
      )
        available.delete(name);

    context.prepareMaterialization(query, this.materializer, compatible, available);

    return compatible;
  }

  public prepareMaterialization(query: LogicalQuery, context: QueryContext): void {
    if (this.options.strategy === "cost-based")
      this.prepare(query, context, this.capturedStatistics(query, context));
  }

  public plan(
    query: LogicalQuery,
    context: QueryContext,
    overlay: {
      readonly hasPendingWrites?: boolean;
      readonly hasSchemaChanges?: boolean;
      readonly protectedSelection?: boolean;
      readonly diagnostics?: boolean;
    } = {},
  ): PhysicalPlan {
    context.assertActive();

    const started = performance.now();

    try {
      if (this.options.strategy === "rule-based")
        return this.baseline.plan(query, context.catalog, context.limits);

      const baselinePlan =
        overlay.diagnostics === false
          ? this.baseline.plan(query, context.catalog, context.limits)
          : undefined;

      if (
        baselinePlan &&
        ["empty", "primary-lookup", "unique-index-lookup"].includes(baselinePlan.access.type)
      ) {
        context.metrics.estimatedRows =
          baselinePlan.access.type === "empty" || query.limit === 0 ? 0 : 1;

        if (
          this.options.strategy !== "cost-based" ||
          overlay.protectedSelection ||
          query.lock ||
          overlay.hasSchemaChanges
        )
          return baselinePlan;

        const covered = entityCoverage(baselinePlan, query, context.catalog);

        if ((query.projection || query.relational) && !covered.access.indexOnly)
          this.prepare(query, context, this.capturedStatistics(query, context));

        return covered;
      }

      const raw = this.statistics.get(query.collection);

      const statistics =
        this.capturedStatistics(query, context) ??
        (raw &&
        raw.schemaSignature !== collectionSchemaSignature(context.catalog.get(query.collection))
          ? raw
          : undefined);

      const collectionStatistics = new Map<string, CollectionStatistics>();

      if (statistics) collectionStatistics.set(query.collection, statistics);

      for (const join of query.joins ?? []) {
        const target = this.capturedStatistics({ collection: join.collection }, context);
        if (target) collectionStatistics.set(join.collection, target);
      }

      const plan = this.planner.plan(
        query,
        planningContext(query, {
          catalog: context.catalog,
          generation: context.snapshot.manifest.transactionId,
          statistics,
          collectionStatistics,
          authenticatedRanges: context.supportsAuthenticatedRanges,
          options: this.options,
          limits: context.limits,
          resources: context.resources,
          hasPendingWrites: overlay.hasPendingWrites ?? false,
          hasSchemaChanges: overlay.hasSchemaChanges ?? false,
          protectedSelection: overlay.protectedSelection ?? false,
          signal: context.signal,
        }),
      );

      const materializationStatistics =
        this.options.strategy === "cost-based"
          ? this.prepare(query, context, statistics, collectionStatistics)
          : undefined;

      const selected = plan.optimizer?.candidates.find(
        (c) => c.id === plan.optimizer?.selectedCandidate,
      )?.cost;

      if (selected) {
        context.metrics.estimatedRows = selected.estimatedRows;
        context.metrics.estimatedPhysicalBytesRead = selected.physicalBytesRead;
        context.metrics.estimatedStorageRequests = selected.storageRequests;
      }

      if (this.options.strategy !== "cost-based") return plan;

      const covered =
        overlay.protectedSelection || overlay.hasSchemaChanges || query.lock
          ? plan
          : entityCoverage(plan, query, context.catalog);

      const estimate = estimateMaterialization(
        covered,
        query,
        context.catalog,
        materializationStatistics,
        this.options,
        context.supportsAuthenticatedRanges,
      );

      return covered.optimizer
        ? Object.freeze({
            ...covered,
            optimizer: Object.freeze({
              ...covered.optimizer,
              materialization: estimate.strategy,
              materializationReason: estimate.reason,
              materializationEstimate: estimate,
            }),
          })
        : covered;
    } finally {
      context.metrics.planningDurationMs += performance.now() - started;
    }
  }
}
