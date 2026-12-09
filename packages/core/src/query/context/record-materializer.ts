import type { StorageDriver } from "@duraxis/storage";
import { assertDigest } from "../../integrity/integrity.js";
import { decodeDocument, type DocumentRecord } from "../../catalog/collection-schema.js";
import {
  decodeRecordDirectory,
  type RecordDirectory,
  type FieldSegment,
} from "../../catalog/segmented-record.js";
import type { StorageKeyManager } from "../../security/storage-key-manager.js";
import {
  estimateBytes,
  ResourceExhaustedError,
  type ResourceScope,
} from "../../resources/resource-manager.js";
import type { ResolvedOptimizerOptions } from "../planner/optimizer-options.js";
import { materializationCost } from "../planner/materialization-cost.js";
import type { QueryContext } from "./query-context.js";

interface DirectoryEntry {
  readonly directory: RecordDirectory;
  readonly version: string;
  readonly bytes: number;
}

interface SegmentRange {
  readonly offset: number;
  readonly length: number;
  readonly fields: readonly FieldSegment[];
}

export class RecordMaterializer {
  private readonly cache = new Map<string, DirectoryEntry>();
  private readonly reservation;
  private bytes = 0;

  public constructor(
    private readonly options: ResolvedOptimizerOptions,
    scope: ResourceScope,
  ) {
    this.reservation = scope.reserve({});
  }

  public close(): void {
    this.cache.clear();
    this.bytes = 0;
    this.reservation.resize({});
  }

  public async read(
    ref: string,
    fields: readonly string[] | undefined,
    storage: StorageDriver,
    keys: StorageKeyManager,
    context: QueryContext,
    full: () => Promise<Uint8Array>,
    sizes?: readonly { readonly field: string; readonly averageBytes: number }[],
  ): Promise<DocumentRecord> {
    const complete = async (reason: string, fallback = false) => {
      context.metrics.fullDocumentReads++;

      if (fallback) context.metrics.materializationFallbacks++;

      const document = decodeDocument(await full(), context.limits.maxDocumentBytes);

      context.metrics.fieldsDecoded += Object.keys(document).length;
      context.metrics.lastMaterializationReason = reason;

      return document;
    };

    const reference = keys.segmentedReference(ref);

    if (
      !fields ||
      !reference ||
      !storage.getRange ||
      !storage.capabilities?.authenticatedRanges ||
      this.options.materialization.strategy === "full-document"
    )
      return complete(
        !reference
          ? "JSON record requires complete verification"
          : !fields
            ? "complete entity or schema validation required"
            : "complete-read policy or driver capability",
      );

    if (storage.hasCached?.(ref)) return complete("verified complete record already cached");
    const cached = this.cache.get(ref);

    if (!cached) {
      const expectedFields = fields.reduce(
        (n, field) => n + (sizes?.find((s) => s.field === field)?.averageBytes ?? 128),
        0,
      );

      const projected = materializationCost(
        "projected-record",
        1 + Number(fields.length > 0),
        reference.directoryBytes + expectedFields,
        this.options.storageProfile,
        this.options.objective,
      );

      const whole = materializationCost(
        "full-document",
        1,
        reference.recordBytes,
        this.options.storageProfile,
        this.options.objective,
      );

      if (projected.totalCost >= whole.totalCost * (1 - this.options.minimumImprovement))
        return complete("directory and extra requests outweigh estimated field savings");
    }

    const directoryLease = context.resources.reserve({
      workingBytes: reference.directoryBytes * (cached ? 3 : 8),
    });

    try {
      const maximum = this.options.materialization.maxRanges;

      let directory: RecordDirectory, version: string;

      if (cached) {
        context.metrics.directoryCacheHits++;

        this.cache.delete(ref);
        this.cache.set(ref, cached);

        ({ directory, version } = cached);
      } else {
        const head = await storage.getRange(
          ref,
          { offset: 0, length: reference.directoryBytes },
          {
            expectedDigest: reference.directoryDigest,
            maxBytes: Math.min(reference.directoryBytes, context.limits.maxStorageReadBytes),
            signal: context.signal,
          },
        );

        if (!head) throw new Error("Missing immutable record directory");

        context.assertActive();

        assertDigest(head.data, reference.directoryDigest);

        directory = decodeRecordDirectory(head.data);
        version = head.version;

        if (
          head.objectSize !== reference.recordBytes ||
          head.objectSize !== directory.directoryBytes + directory.payloadBytes
        )
          throw new Error("Segmented object length mismatch");

        context.metrics.directoryReads++;
        context.metrics.projectedPhysicalBytesRead += head.physicalBytesRead;
        context.metrics.rangeRequests++;

        const bytes = estimateBytes(directory) + ref.length * 2 + version.length * 2 + 128;

        if (bytes <= this.options.materialization.directoryCacheBytes) {
          while (
            this.bytes + bytes > this.options.materialization.directoryCacheBytes ||
            this.cache.size >= 1024
          ) {
            const oldest = this.cache.keys().next().value!;

            this.bytes -= this.cache.get(oldest)!.bytes;
            this.cache.delete(oldest);
          }

          this.reservation.resize({ workingBytes: this.bytes + bytes });
          this.cache.set(ref, { directory, version, bytes });

          this.bytes += bytes;
        }
      }

      if (directory.logicalBytes > context.limits.maxDocumentBytes)
        throw new ResourceExhaustedError("documentBytes", context.limits.maxDocumentBytes);

      const wanted = new Set(fields);
      const selected = directory.fields.filter((f) => wanted.has(f.field));

      let ranges: SegmentRange[] = selected.map((f) => ({
        offset: directory.directoryBytes + f.offset,
        length: f.length,
        fields: [f],
      }));

      const profile = this.options.storageProfile;

      const merged: SegmentRange[] = [];

      for (const range of ranges) {
        const previous = merged.at(-1);

        const gap = previous ? range.offset - previous.offset - previous.length : Infinity;

        if (
          previous &&
          materializationCost("projected-record", 0, gap, profile, this.options.objective)
            .totalCost <=
            materializationCost("projected-record", 1, 0, profile, this.options.objective).totalCost
        ) {
          merged[merged.length - 1] = {
            offset: previous.offset,
            length: range.offset + range.length - previous.offset,
            fields: [...previous.fields, ...range.fields],
          };
        } else merged.push(range);
      }

      ranges = merged;

      const selectedBytes = ranges.reduce((n, r) => n + r.length, 0);
      const selective = materializationCost(
        "projected-record",
        ranges.length,
        selectedBytes,
        profile,
        this.options.objective,
      );

      const fullCost = materializationCost(
        "full-document",
        1,
        directory.directoryBytes + directory.payloadBytes,
        profile,
        this.options.objective,
      );

      if (
        ranges.length > maximum ||
        selective.totalCost >= fullCost.totalCost * (1 - this.options.minimumImprovement)
      )
        return complete(
          ranges.length > maximum
            ? "range budget exceeded"
            : "complete read has lower total estimated cost after directory discovery",
          true,
        );

      const result: DocumentRecord = {};
      const lease = context.resources.reserve({ workingBytes: selectedBytes * 3 + 256 });

      try {
        for (const range of ranges) {
          context.assertActive();

          const read = await storage.getRange(
            ref,
            { offset: range.offset, length: range.length },
            {
              segments: range.fields.map((f) => ({
                offset: directory.directoryBytes + f.offset - range.offset,
                length: f.length,
                digest: f.digest,
              })),
              expectedVersion: version,
              maxBytes: Math.min(context.limits.maxStorageReadBytes, range.length),
              signal: context.signal,
            },
          );

          if (
            !read ||
            read.offset !== range.offset ||
            read.data.byteLength !== range.length ||
            read.objectSize !== reference.recordBytes ||
            read.version !== version
          )
            throw new Error("Invalid segmented field range response");

          context.metrics.rangeRequests++;
          context.metrics.projectedPhysicalBytesRead += read.physicalBytesRead;

          context.metrics.coalescedBytes +=
            range.length - range.fields.reduce((n, f) => n + f.length, 0);

          for (const field of range.fields) {
            const offset = directory.directoryBytes + field.offset - range.offset;
            const data = read.data.subarray(offset, offset + field.length);

            assertDigest(data, field.digest);

            Object.defineProperty(result, field.field, {
              value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)),
              enumerable: true,
              writable: true,
              configurable: true,
            });

            context.metrics.fieldsDecoded++;
          }
        }

        context.metrics.projectedDocumentReads++;
        context.metrics.lastMaterializationReason =
          "selected fields have lower estimated total cost";

        return result;
      } finally {
        lease.release();
      }
    } finally {
      directoryLease.release();
    }
  }
}
