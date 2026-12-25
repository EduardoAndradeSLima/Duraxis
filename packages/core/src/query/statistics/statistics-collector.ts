import {
  collectionSchemaSignature,
  fieldDefinition,
  indexedValue,
  indexFields,
  type IndexScalar,
} from "../../catalog/collection-schema-model.js";
import { encodeCompositeKey, encodeScalar } from "../../indexes/index-key.js";
import { ResourceExhaustedError, estimateBytes } from "../../resources/resource-manager.js";
import type { QueryContext } from "../context/query-context.js";
import type { AnalyzeOptions, CollectionStatistics } from "./statistics.types.js";

export async function collectStatistics(
  context: QueryContext,
  collection: string,
  options: AnalyzeOptions,
): Promise<CollectionStatistics> {
  const schema = context.catalog.get(collection);

  if (!schema) throw new Error(`Unknown collection: ${collection}`);

  const maxRecords = options.maxRecords ?? 10000;
  const maxBytes =
    options.maxBytes ?? Math.min(context.limits.maxQueryWorkingBytes, 16 * 1024 * 1024);

  const maxDistinct = options.maxDistinctValues ?? 64;

  const sampled = options.mode === "sample";
  const duration = options.maxDurationMs ?? context.limits.maxQueryDurationMs;
  const deadline = performance.now() + duration;

  const maxRequests = options.maxStorageRequests ?? 100000;
  const maxWorking = options.maxWorkingBytes ?? context.limits.maxQueryWorkingBytes;

  if (
    (options.mode !== undefined && options.mode !== "full" && options.mode !== "sample") ||
    (options.seed !== undefined &&
      (!Number.isSafeInteger(options.seed) || options.seed < 0 || options.seed > 0xffffffff)) ||
    (options.persist !== undefined && typeof options.persist !== "boolean")
  )
    throw new TypeError("Invalid statistics analysis options");

  if (
    ![maxRecords, maxBytes, maxDistinct, duration, maxRequests, maxWorking].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    ) ||
    maxDistinct > 1024
  )
    throw new RangeError("Invalid statistics analysis limits");

  const declared = Object.keys(schema.fields ?? {});

  if (declared.length > 256 || schema.indexes.length > 128)
    throw new ResourceExhaustedError("statisticsSchemaEntries", 256);

  // Scans omit encrypted values. Counting them as missing would skew field statistics.
  const fields = declared.filter((field) => !schema.fields?.[field]?.encrypted);
  const state = fields.map((field) => ({
    field,
    bytes: 0,
    nulls: 0,
    missing: 0,
    counts: new Map<string, { value: IndexScalar; count: number }>(),
    exact: true,
  }));

  const indexes = schema.indexes.map((index) => ({
    index,
    count: 0,
    bytes: 0,
    prefixes: indexFields(index).map(() => ({ values: new Set<string>(), exact: true })),
  }));

  let count = 0,
    total = 0,
    working = 4096 + fields.length * 256 + indexes.length * 256;
  let draws = 0,
    mass = 0,
    squaredMass = 0;

  const scope = context.resources.child({
    workingBytes: Math.min(maxWorking, context.limits.maxQueryWorkingBytes),
  });

  context.setAnalysisBudget(maxRequests, maxBytes, duration);

  const timer = setTimeout(
    () => context.cancel(new ResourceExhaustedError("statisticsDurationMs", duration)),
    duration,
  );

  timer.unref();

  try {
    const reservation = scope.reserve({ workingBytes: working });

    const source = sampled
      ? context.sampleCollection(collection, maxRecords, options.seed ?? 0x51f15e)
      : (async function* () {
          for await (const row of context.scanCollection(collection, { signal: options.signal }))
            yield { row, weight: 1 };
        })();

    let samplingStopped: string | undefined;

    try {
      for await (const sample of source) {
        options.signal?.throwIfAborted();
        context.assertActive();

        if (performance.now() > deadline)
          throw new ResourceExhaustedError("statisticsDurationMs", duration);

        if (context.metrics.physicalStorageRequests > maxRequests)
          throw new ResourceExhaustedError("statisticsRequests", maxRequests);

        if (context.metrics.physicalBytesRead > maxBytes)
          throw new ResourceExhaustedError("statisticsReadBytes", maxBytes);

        const row = sample.row;

        if (!row) {
          draws++;
          continue;
        }

        const weight = sample.weight;
        const rowMemory = scope.reserve({
          workingBytes:
            estimateBytes(row.document, maxWorking, context.limits.maxDocumentDepth) * 3,
        });

        try {
          if (count + 1 > maxRecords)
            throw new ResourceExhaustedError("statisticsRecords", maxRecords);

          const contribution = Buffer.byteLength(JSON.stringify(row.document)) * weight;

          if (
            context.metrics.physicalBytesRead > maxBytes ||
            (!sampled && total + contribution > maxBytes)
          )
            throw new ResourceExhaustedError("statisticsReadBytes", maxBytes);

          options.signal?.throwIfAborted();
          context.assertActive();

          if (performance.now() > deadline)
            throw new ResourceExhaustedError("statisticsDurationMs", duration);

          draws++;
          count++;
          mass += weight;
          squaredMass += weight * weight;
          total += contribution;

          for (const field of state) {
            const definition = fieldDefinition(schema, field.field);
            const present = definition?.primary || Object.hasOwn(row.document, field.field);

            if (!present) {
              field.missing += weight;
              continue;
            }

            const value = definition?.primary ? row.id : row.document[field.field];

            field.bytes += Buffer.byteLength(JSON.stringify(value)) * weight;

            if (value === null) field.nulls += weight;
            if (definition?.type === "json") continue;

            const scalar = indexedValue(row.document, field.field, definition, row.id);

            if (scalar === undefined) continue;

            if (typeof scalar === "string" && scalar.length > 128) {
              field.exact = false;
              continue;
            }

            const key = Buffer.from(encodeScalar(scalar)).toString("hex");

            if (key.length > 512) {
              field.exact = false;
              continue;
            }

            const existing = field.counts.get(key);

            if (existing) existing.count += weight;
            else if (field.counts.size < maxDistinct) {
              working +=
                key.length * 2 + (typeof scalar === "string" ? scalar.length * 2 : 16) + 160;

              reservation.resize({ workingBytes: working });
              field.counts.set(key, { value: scalar, count: weight });
            } else field.exact = false;
          }

          for (const index of indexes) {
            const parts = indexFields(index.index);

            const values = parts.map((part) =>
              indexedValue(row.document, part.field, fieldDefinition(schema, part.field), row.id),
            );

            if (values.some((v) => v === undefined)) continue;

            const scalars = values.filter((v): v is IndexScalar => v !== undefined);

            index.count += weight;
            index.bytes +=
              weight *
              (encodeCompositeKey(scalars.map((value, i) => ({ value, order: parts[i]!.order })))
                .byteLength +
                encodeScalar(row.id).byteLength +
                32);

            for (let i = 0; i < scalars.length; i++) {
              const prefix = index.prefixes[i]!;

              const key = Buffer.from(
                encodeCompositeKey(
                  scalars.slice(0, i + 1).map((value, j) => ({ value, order: parts[j]!.order })),
                ),
              ).toString("hex");

              if (prefix.values.has(key)) continue;

              if (prefix.values.size < maxDistinct) {
                working += key.length * 2 + 80;

                reservation.resize({ workingBytes: working });
                prefix.values.add(key);
              } else prefix.exact = false;
            }
          }
        } finally {
          rowMemory.release();
        }
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      if (
        !sampled ||
        !count ||
        !(error instanceof ResourceExhaustedError) ||
        ![
          "statisticsRequests",
          "statisticsReadBytes",
          "statisticsDuration",
          "statisticsDurationMs",
        ].includes(error.resource)
      )
        throw error;
      samplingStopped = error.resource;
    }

    options.signal?.throwIfAborted();
    if (!samplingStopped) context.assertActive();

    const recordCount = sampled ? Math.round(mass / Math.max(1, draws)) : count;

    const averageRecordBytes = mass ? total / mass : 0;

    const effective = squaredMass ? (mass * mass) / squaredMass : 0;

    return {
      analyzedAt: Date.now(),
      recordCountExact: !sampled,
      mutationCount: 0,
      revision: 0,
      ...(samplingStopped ? { samplingStopped } : {}),
      collection,
      schemaSignature: collectionSchemaSignature(schema) ?? "",
      generation: context.snapshot.manifest.transactionId,
      recordCount,
      totalRecordBytes: sampled ? averageRecordBytes * recordCount : total,
      averageRecordBytes,
      sampleSize: count,
      confidence: sampled ? Math.min(0.9, Math.sqrt(effective) / (Math.sqrt(effective) + 4)) : 1,
      fields: state.map((s) => ({
        field: s.field,
        averageBytes: mass ? s.bytes / mass : 0,
        nullFraction: mass ? s.nulls / mass : 0,
        missingFraction: mass ? s.missing / mass : 0,
        distinctValues: s.counts.size,
        distinctValuesExact: !sampled && s.exact,
        valueCounts: [...s.counts.values()].map((v) => ({
          value: v.value,
          count: sampled ? Math.round((v.count / Math.max(1, mass)) * recordCount) : v.count,
        })),
      })),
      indexes: indexes.map((s) => ({
        index: s.index.name,
        entryCount: sampled ? s.count / Math.max(1, draws) : s.count,
        distinctPrefixes: s.prefixes.map((p) => p.values.size),
        distinctPrefixesExact: s.prefixes.map((p) => !sampled && p.exact),
        averageEntryBytes: s.count ? s.bytes / s.count : 0,
      })),
    };
  } finally {
    clearTimeout(timer);
    scope.close();
  }
}
