import { collectionSchemaSignature, indexFields } from "../../catalog/collection-schema-model.js";
import type { PhysicalPlan } from "./physical-plan.js";
import type { PlanningContext } from "./query-planner.js";
import { materializationCost } from "./materialization-cost.js";
import type { JoinCostEstimate } from "./cost-model.js";

export function estimateJoinWork(plan: PhysicalPlan, inputRows: number, context: PlanningContext) {
  let rows = inputRows,
    requests = 0,
    bytes = 0,
    cpu = 0,
    memory = 0,
    lookups = 0;

  const profile = context.options.storageProfile;
  const details: JoinCostEstimate[] = [];

  for (const join of plan.joins ?? []) {
    const schema = context.catalog.get(join.collection)!;
    const candidate = context.collectionStatistics?.get(join.collection);

    const stats =
      candidate?.collection === join.collection &&
      candidate.schemaSignature === collectionSchemaSignature(schema) &&
      candidate.generation === context.generation &&
      candidate.confidence >= 0.25
        ? candidate
        : undefined;

    const index = schema.indexes.find((i) => i.name === join.index);

    const summary =
      index &&
      stats?.indexes.find(
        (i) => i.index === join.index && i.distinctPrefixes.length === indexFields(index).length,
      );

    const population = stats?.recordCount ?? 1000;
    const ndv = Math.max(
      1,
      summary?.distinctPrefixes[Math.max(0, join.keys.length - 1)] ?? Math.sqrt(population),
    );

    const fanout =
      index?.unique && indexFields(index).length === join.keys.length
        ? 1
        : Math.max(0, (summary?.entryCount ?? population) / ndv);

    const unique = Math.min(rows, ndv);
    const calls = unique <= join.cacheEntries ? unique : rows;

    const height = Math.max(
      1,
      Math.ceil(Math.log2(population + 1) / Math.log2(Math.max(2, profile.entriesPerPage))),
    );

    const targetRows = calls * fanout;

    const fullBytes = stats?.averageRecordBytes || 1024;

    const documentBytes = join.indexOnly
      ? 0
      : materializationCost("full-document", 1, fullBytes, profile, context.options.objective)
          .physicalBytesRead;

    const pages =
      calls * height +
      Math.ceil((targetRows * (summary?.averageEntryBytes ?? 128)) / profile.pageBytes);

    details.push({
      alias: join.alias,
      inputRows: rows,
      fanout,
      targetLookups: calls,
      storageRequests: pages + (join.indexOnly ? 0 : targetRows),
      physicalBytesRead: pages * profile.pageBytes + targetRows * documentBytes,
      confidence: stats?.confidence ?? 0.2,
    });

    requests += pages + (join.indexOnly ? 0 : targetRows);

    bytes += pages * profile.pageBytes + targetRows * documentBytes;

    lookups += calls;

    cpu += targetRows * (1 + documentBytes / 64);

    memory = Math.max(
      memory,
      Math.min(join.batchSize, rows) * Math.max(1, fanout) * (documentBytes + 128) * 2 +
        Math.min(join.cacheEntries, unique) * 128,
    );

    rows *= join.type === "left" ? Math.max(1, fanout) : fanout;
  }

  return { rows, requests, bytes, cpu, memory, lookups, details };
}
