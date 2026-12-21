import {
  indexFields,
  primaryColumn,
  type CollectionDefinition,
} from "../../catalog/collection-schema-model.js";
import type { LogicalQuery, QueryPredicate } from "../model/query.js";
import { estimateSelectivity } from "../statistics/selectivity-estimator.js";
import type { CollectionStatistics } from "../statistics/statistics.types.js";
import type { OptimizationObjective, StorageCostProfile } from "./optimizer-options.js";
import type { PhysicalAccess, PhysicalPlan } from "./physical-plan.js";
import type { MaterializationEstimate } from "./materialization-estimate.js";

export type MaterializationStrategy = MaterializationEstimate["strategy"];

export interface JoinCostEstimate {
  readonly alias: string;
  readonly inputRows: number;
  readonly fanout: number;
  readonly targetLookups: number;
  readonly storageRequests: number;
  readonly physicalBytesRead: number;
  readonly confidence: number;
}

export interface PlanCost {
  readonly joinEstimates?: readonly JoinCostEstimate[];
  readonly estimatedRows: number;
  readonly entriesExamined: number;
  readonly storageRequests: number;
  readonly physicalBytesRead: number;
  readonly documentRetrievals: number;
  readonly cpuWork: number;
  readonly peakMemoryBytes: number;
  readonly startupCost: number;
  readonly totalCost: number;
  readonly monetaryCostUsd?: number;
  readonly confidence: number;
  readonly materialization: MaterializationStrategy;
}

interface AccessWork {
  rows: number;
  entries: number;
  documents: number;
  pages: number;
  depth: number;
  confidence: number;
}

function accessWork(
  access: PhysicalAccess,
  statistics: CollectionStatistics,
  schema: CollectionDefinition,
  profile: StorageCostProfile,
): AccessWork {
  const records = Math.max(1, statistics.recordCount);

  const height = Math.max(
    1,
    Math.ceil(Math.log(records + 1) / Math.log(Math.max(2, profile.entriesPerPage))),
  );

  const predicate: QueryPredicate[] = [];
  const primary = primaryColumn(schema)[0];

  let population = records;
  let entryBytes = 128;

  if ("index" in access) {
    const indexStats = statistics.indexes.find((i) => i.index === access.index);

    population = Math.max(1, indexStats?.entryCount ?? records);
    entryBytes = indexStats?.averageEntryBytes || 128;

    const index = schema.indexes.find((i) => i.name === access.index)!;

    if ("prefix" in access)
      access.prefix.forEach((v, i) =>
        predicate.push({
          type: "comparison",
          field: indexFields(index)[i]!.field,
          operator: "eq",
          value: v,
        }),
      );

    if (access.type === "secondary-index-range-scan" && access.range)
      for (const operator of ["gt", "gte", "lt", "lte"] as const) {
        const value = access.range[operator];

        if (value !== undefined)
          predicate.push({
            type: "comparison",
            field: indexFields(index)[access.prefix.length]!.field,
            operator,
            value,
          });
      }

    if (access.type === "secondary-multi-lookup")
      predicate.push({
        type: "in",
        field: indexFields(index)[access.prefix.length]!.field,
        values: access.values,
      });
  }

  if (access.type === "primary-range-scan")
    for (const operator of ["gt", "gte", "lt", "lte"] as const) {
      const value = access.range[operator];

      if (value !== undefined)
        predicate.push({ type: "comparison", field: primary, operator, value });
    }

  if (access.type === "union" || access.type === "intersection") {
    const children = access.inputs.map((a) => accessWork(a, statistics, schema, profile));

    const rows =
      access.type === "union"
        ? Math.min(
            records,
            children.reduce((n, c) => n + c.rows, 0),
          )
        : Math.min(...children.map((c) => c.rows));

    return {
      rows,
      entries: children.reduce((n, c) => n + c.entries, 0),
      documents: children.reduce((n, c) => n + c.documents, 0),
      pages: children.reduce((n, c) => n + c.pages, 0),
      depth: Math.max(...children.map((c) => c.depth)),
      confidence: 0.2,
    };
  }

  if (access.type === "empty")
    return {
      rows: 0,
      entries: 0,
      documents: 0,
      pages: 0,
      depth: 0,
      confidence: 1,
    };

  const estimate = estimateSelectivity(
    predicate.length ? { type: "and", predicates: predicate } : undefined,
    statistics,
  );

  let rows = Math.max(1, Math.min(population, records * estimate.fraction));
  let lookups = "index" in access && !access.indexOnly ? rows : 0;

  if (access.type === "primary-lookup" || access.type === "unique-index-lookup") rows = 1;
  if (access.type === "primary-multi-lookup") rows = Math.min(records, access.ids.length);

  if ("index" in access && !access.indexOnly) lookups = rows;

  let pages = height + Math.ceil((rows * entryBytes) / profile.pageBytes);

  if (access.type === "primary-lookup") pages = height;
  if (access.type === "unique-index-lookup") pages = height;

  if (access.type === "primary-multi-lookup")
    pages = height + Math.min(rows * height, Math.ceil((records * entryBytes) / profile.pageBytes));

  if (access.type === "secondary-multi-lookup") pages += access.values.length * height;

  const primaryPages = Math.min(
    lookups * height,
    height + Math.ceil((records * 128) / profile.pageBytes),
  );

  return {
    rows,
    entries: rows,
    documents: access.indexOnly ? 0 : rows,
    pages: pages + primaryPages,
    depth: height * (lookups ? 2 : 1),
    confidence: estimate.confidence,
  };
}

export function estimatePlanCost(
  plan: PhysicalPlan,
  query: LogicalQuery,
  statistics: CollectionStatistics,
  schema: CollectionDefinition,
  profile: StorageCostProfile,
  objective: OptimizationObjective,
  materialization?: MaterializationEstimate,
  joins?: {
    readonly requests: number;
    readonly bytes: number;
    readonly rows: number;
    readonly cpu: number;
    readonly memory: number;
    readonly details?: readonly JoinCostEstimate[];
  },
): PlanCost {
  const work = accessWork(plan.access, statistics, schema, profile);
  const recordBytes = materialization?.bytesPerDocument ?? (statistics.averageRecordBytes || 1024);

  let filtered = Math.min(
    work.rows,
    Math.max(
      work.rows ? 1 : 0,
      statistics.recordCount * estimateSelectivity(query.where, statistics).fraction,
    ),
  );

  const canStop = !plan.requiresSort && !query.relational && !query.joins?.length;

  let fraction = 1;

  if (plan.limit === 0) fraction = 0;
  else if ((canStop && plan.limit !== undefined) || plan.boundary) {
    const wanted = plan.boundary ? 1 : plan.limit!;

    const visits = Math.ceil(
      wanted / Math.max(1 / Math.max(1, statistics.recordCount), filtered / Math.max(1, work.rows)),
    );

    fraction = Math.min(1, visits / Math.max(1, work.rows));
  }

  const documents = work.documents * fraction;

  const pages =
    fraction === 0
      ? 0
      : Math.min(
          work.pages,
          work.depth + Math.ceil(Math.max(0, work.pages - work.depth) * fraction),
        );

  const entries = work.entries * fraction;

  const requests =
    pages + documents * (materialization?.requestsPerDocument ?? 1) + (joins?.requests ?? 0);

  const bytes = pages * profile.pageBytes + documents * recordBytes + (joins?.bytes ?? 0);

  filtered *= fraction;

  if (joins) filtered = joins.rows;

  const groupCount = query.relational?.groupBy?.length
    ? Math.min(
        filtered,
        Math.max(
          1,
          ...query.relational.groupBy.map(
            (f) => statistics.fields.find((s) => s.field === f)?.distinctValues ?? filtered,
          ),
        ),
      )
    : query.relational?.select.some((e) => e.type === "aggregate")
      ? 1
      : filtered;

  const sorted = plan.requiresSort ? groupCount : 0;

  const sortWidth =
    plan.limit !== undefined && query.relational
      ? Math.min(sorted, Math.max(1, plan.limit))
      : sorted;

  const cpu =
    entries * (1 + (query.relational?.select.length ?? 0)) +
    (documents * recordBytes) / 64 +
    sorted * Math.log2(Math.max(2, sortWidth)) +
    (joins?.cpu ?? 0);

  const window = ["collection-scan", "primary-range-scan"].includes(plan.access.type) ? 1 : 32;

  const concurrency = Math.min(window, profile.effectiveReadConcurrency);

  const stateBytes =
    fraction === 0
      ? 0
      : (plan.aggregationStrategy === "hash" ? groupCount * 256 : 256) +
        (plan.distinctStrategy === "hash" ? groupCount * 128 : 0) +
        sortWidth * (query.relational ? 128 : recordBytes * 2) +
        (documents ? Math.min(documents, window) * recordBytes * 2 : 0) +
        Math.min(pages * profile.pageBytes, 4 * 1024 * 1024) +
        (joins?.memory ?? 0);

  const cpuCost = cpu * profile.cpuUnitCost;

  const ioCost =
    requests * profile.requestCost +
    pages * profile.sequentialReadCost +
    documents * profile.randomReadCost +
    bytes * profile.readByteCost;

  const latencyCost =
    (pages +
      Math.ceil(documents / concurrency) * (materialization?.requestsPerDocument ?? 1) +
      (joins?.requests ?? 0)) *
      profile.requestCost +
    pages * profile.sequentialReadCost +
    (documents * profile.randomReadCost) / concurrency +
    bytes * profile.readByteCost +
    cpuCost;

  const monetary =
    profile.requestPriceUsd !== undefined && profile.transferPricePerGbUsd !== undefined
      ? requests * profile.requestPriceUsd + (bytes / 1e9) * profile.transferPricePerGbUsd
      : undefined;

  const score =
    objective === "latency"
      ? latencyCost
      : objective === "memory"
        ? stateBytes / 1024 + cpuCost + ioCost
        : objective === "monetary-cost"
          ? monetary! / profile.monetaryUnitUsd!
          : objective === "throughput"
            ? ioCost + cpuCost
            : (ioCost + cpuCost + latencyCost) / 2;

  return {
    ...(joins?.details ? { joinEstimates: joins.details } : {}),
    estimatedRows: filtered,
    entriesExamined: entries,
    storageRequests: requests,
    physicalBytesRead: bytes,
    documentRetrievals: documents,
    cpuWork: cpu,
    peakMemoryBytes: stateBytes,
    startupCost: fraction === 0 ? 0 : work.depth * profile.requestCost,
    totalCost: score,
    ...(monetary !== undefined ? { monetaryCostUsd: monetary } : {}),
    confidence: Math.min(
      statistics.confidence,
      work.confidence,
      ...(joins?.details?.map((j) => j.confidence) ?? [1]),
    ),
    materialization:
      materialization?.strategy ??
      (plan.access.type === "empty" || plan.limit === 0
        ? "none"
        : plan.access.indexOnly
          ? "index-only"
          : "full-document"),
  };
}
