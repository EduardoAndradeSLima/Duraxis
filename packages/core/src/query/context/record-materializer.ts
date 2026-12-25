import type { StorageKeyManager } from "../../security/storage-key-manager.js";
import { normalizePhysicalStorage } from "../../physical/public-boundary.js";
import type { StorageDriver } from "@duraxis/storage";
import { type DocumentRecord } from "../../catalog/collection-schema-model.js";
import type {
  RecordProjection,
  RecordFieldRange,
  RecordProjectionRead,
  RecordReadPlan,
} from "../../physical/contracts/record-storage-strategy.js";
import type { PhysicalStorageContext } from "../../physical/contracts/physical-storage-context.js";
import {
  estimateBytes,
  ResourceExhaustedError,
  type ResourceScope,
} from "../../resources/resource-manager.js";
import type { ResolvedOptimizerOptions } from "../planner/optimizer-options.js";
import { materializationCost } from "../planner/materialization-cost.js";
import type { QueryContext } from "./query-context.js";

interface ProjectionEntry {
  readonly layout: RecordProjection;
  readonly version: string;
  readonly bytes: number;
}

interface ProjectionRange {
  readonly offset: number;
  readonly length: number;
  readonly fields: readonly RecordFieldRange[];
}

export class RecordMaterializer {
  private readonly cache = new Map<string, ProjectionEntry>();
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
    return this.readPhysical(
      ref,
      fields,
      storage,
      normalizePhysicalStorage(keys),
      context,
      full,
      sizes,
    );
  }

  /** @internal */
  public async readPhysical(
    ref: string,
    fields: readonly string[] | undefined,
    storage: StorageDriver,
    physicalKeys: PhysicalStorageContext,
    context: QueryContext,
    full: () => Promise<Uint8Array>,
    sizes?: readonly { readonly field: string; readonly averageBytes: number }[],
    readPlan: RecordReadPlan | undefined = undefined,
  ): Promise<DocumentRecord> {
    context.assertActive();

    const complete = async (reason: string, fallback = false) => {
      context.metrics.fullDocumentReads++;

      if (fallback) context.metrics.materializationFallbacks++;
      let bytes: Uint8Array | undefined;
      try {
        bytes = await full();
        context.assertActive();
        const document = physicalKeys.physical.records.decode(
          bytes,
          context.limits.maxDocumentBytes,
          plan.decoding,
          context.resources,
        );
        context.metrics.fieldsDecoded += Object.keys(document).length;
        context.metrics.lastMaterializationReason = reason;
        return document;
      } finally {
        if (bytes) physicalKeys.physical.records.releaseValidation?.(bytes);
      }
    };

    const decodeSelectedFromFullBytes = async (reason: string) => {
      context.metrics.fullDocumentReads++;
      const bounds = physicalKeys.physical.codec.records.resourceBounds(
        context.limits.maxDocumentBytes,
        plan.maxBytes,
      );
      let reservation: ReturnType<typeof context.resources.reserve> | undefined;
      let bytes: Uint8Array | undefined;
      try {
        bytes = await full();
        context.assertActive();
        reservation = context.resources.reserve({ workingBytes: bounds.decodingWorkingBytes });
        // A verification or authentication error escapes and is never retried through another
        // materialization path.
        const values = physicalKeys.physical.codec.records.decodeFields(
          bytes,
          fields!,
          plan.decoding.schema,
          plan.decoding.layout,
          plan.decoding,
        );
        const document: DocumentRecord = Object.fromEntries(values);
        estimateBytes(
          document,
          context.limits.maxQueryWorkingBytes,
          context.limits.maxDocumentDepth,
        );
        context.metrics.fieldsDecoded += values.size;
        context.metrics.lastMaterializationReason = reason;
        return document;
      } finally {
        if (bytes) physicalKeys.physical.records.releaseValidation?.(bytes);
        reservation?.release();
      }
    };

    const plan = await (readPlan ??
      physicalKeys.physical.records.planRead(
        ref,
        context.limits.maxDocumentBytes,
        context.limits.maxStorageReadBytes,
      ));
    context.assertActive();
    const reference: RecordProjectionRead | undefined = plan.projection;

    const codecCapabilities =
      plan.capabilities ??
      (plan.projection
        ? {
            ...physicalKeys.physical.codec.records.capabilities(),
            fieldRead: { kind: "storage-ranges" as const, authentication: "per-field" as const },
          }
        : physicalKeys.physical.codec.records.capabilities());

    const rangeReader = storage.getRange?.bind(storage);
    const canReadRanges =
      codecCapabilities.fieldRead.kind === "storage-ranges" &&
      codecCapabilities.fieldRead.authentication === "per-field" &&
      reference !== undefined &&
      rangeReader !== undefined &&
      storage.capabilities?.authenticatedRanges === true &&
      this.options.materialization.strategy !== "full-document";

    if (
      fields &&
      !canReadRanges &&
      codecCapabilities.fieldDecode.kind === "serialized-field-selective" &&
      codecCapabilities.validation.kind === "independent-structure" &&
      this.options.materialization.strategy !== "full-document"
    )
      return decodeSelectedFromFullBytes(
        "codec selectively decoded fields from authenticated full bytes",
      );

    if (!fields || !canReadRanges)
      return complete(
        !reference
          ? "codec representation requires complete verification"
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
        reference.range.length + expectedFields,
        this.options.storageProfile,
        this.options.objective,
        false,
        {
          decodedBytes: expectedFields,
          authenticatedBytes: reference.range.length + expectedFields,
          metadataBytes: reference.range.length,
          authenticationRanges: 1 + fields.length,
        },
      );

      const whole = materializationCost(
        "full-document",
        1,
        reference.recordBytes,
        this.options.storageProfile,
        this.options.objective,
        false,
        { authenticatedBytes: reference.recordBytes, authenticationRanges: 1 },
      );

      if (projected.totalCost >= whole.totalCost * (1 - this.options.minimumImprovement))
        return codecCapabilities.fieldDecode.kind === "serialized-field-selective" &&
          codecCapabilities.validation.kind === "independent-structure"
          ? decodeSelectedFromFullBytes("full bytes cost less than authenticated field ranges")
          : complete("layout and extra requests outweigh estimated field savings");
    }

    const metadataLease = context.resources.reserve({
      workingBytes: reference.workingBytes(Boolean(cached)),
    });

    try {
      const maximum = this.options.materialization.maxRanges;

      let layout: RecordProjection, version: string;

      if (cached) {
        context.metrics.directoryCacheHits++;

        this.cache.delete(ref);
        this.cache.set(ref, cached);

        ({ layout, version } = cached);
      } else {
        const head = await rangeReader!(ref, reference.range, {
          expectedDigest: reference.expectedDigest,
          maxBytes: Math.min(reference.range.length, context.limits.maxStorageReadBytes),
          signal: context.signal,
        });

        if (!head) throw new Error("Missing immutable record directory");

        context.assertActive();

        layout = reference.decodeMetadata(head);
        version = head.version;

        context.metrics.directoryReads++;
        context.metrics.projectedPhysicalBytesRead += head.physicalBytesRead;
        context.metrics.rangeRequests++;

        const bytes = layout.cacheBytes + ref.length * 2 + version.length * 2 + 128;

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
          this.cache.set(ref, { layout, version, bytes });

          this.bytes += bytes;
        }
      }

      if (layout.logicalBytes > context.limits.maxDocumentBytes)
        throw new ResourceExhaustedError("documentBytes", context.limits.maxDocumentBytes);

      const wanted = new Set(fields);

      const unique = new Map<string, ProjectionRange>();

      const selected = layout.fields
        .filter((f) => wanted.has(f.field))
        .sort((a, b) => a.offset - b.offset || a.length - b.length);

      for (const field of selected) {
        if (
          !Number.isSafeInteger(field.offset) ||
          !Number.isSafeInteger(field.length) ||
          field.offset < 0 ||
          field.length <= 0 ||
          field.length > layout.recordBytes - field.offset ||
          !/^[a-f0-9]{64}$/.test(field.digest)
        )
          throw new Error("Invalid physical projection range");

        const key = `${field.offset}:${field.length}`;
        const previous = unique.get(key);

        if (previous) {
          if (previous.fields[0]!.digest !== field.digest)
            throw new Error("Inconsistent physical group digest");

          unique.set(key, { ...previous, fields: [...previous.fields, field] });
        } else unique.set(key, { offset: field.offset, length: field.length, fields: [field] });
      }

      let ranges: ProjectionRange[] = [...unique.values()];

      const profile = this.options.storageProfile;

      const merged: ProjectionRange[] = [];

      for (const range of ranges) {
        const previous = merged.at(-1);

        const gap = previous ? range.offset - previous.offset - previous.length : Infinity;

        if (gap < 0) throw new Error("Overlapping physical projection ranges");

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
        false,
        {
          decodedBytes: selected.reduce(
            (sum, field) => sum + (field.valueLength ?? field.length),
            0,
          ),
          authenticatedBytes: [...unique.values()].reduce((sum, range) => sum + range.length, 0),
          authenticationRanges: unique.size,
        },
      );

      const fullCost = materializationCost(
        "full-document",
        1,
        layout.recordBytes,
        profile,
        this.options.objective,
        false,
        { authenticatedBytes: layout.recordBytes, authenticationRanges: 1 },
      );

      if (
        ranges.length > maximum ||
        selective.totalCost >= fullCost.totalCost * (1 - this.options.minimumImprovement)
      )
        return complete(
          ranges.length > maximum
            ? "range budget exceeded"
            : "complete read has lower total estimated cost after layout discovery",
          true,
        );

      const result: DocumentRecord = {};

      for (const field of layout.inlineFields ?? [])
        if (wanted.has(field.field)) {
          if (
            selected.some((range) => range.field === field.field) ||
            Object.hasOwn(result, field.field)
          )
            throw new Error("Duplicate physical projection field");

          Object.defineProperty(result, field.field, {
            value: field.value,
            enumerable: true,
            writable: true,
            configurable: true,
          });

          context.metrics.fieldsDecoded++;
        }

      const lease = context.resources.reserve({ workingBytes: selectedBytes * 3 + 256 });

      try {
        for (const range of ranges) {
          context.assertActive();

          const read = await rangeReader!(
            ref,
            { offset: range.offset, length: range.length },
            {
              segments: [
                ...new Map(
                  range.fields.map((f) => [
                    `${f.offset}:${f.length}`,
                    {
                      offset: f.offset - range.offset,
                      length: f.length,
                      digest: f.digest,
                    },
                  ]),
                ).values(),
              ],
              expectedVersion: version,
              maxBytes: Math.min(context.limits.maxStorageReadBytes, range.length),
              signal: context.signal,
            },
          );

          context.assertActive();
          const verified = reference.validateFieldResponse(read, range, version);

          context.metrics.rangeRequests++;
          context.metrics.projectedPhysicalBytesRead += verified.physicalBytesRead;

          context.metrics.coalescedBytes +=
            range.length -
            [
              ...new Map(range.fields.map((f) => [`${f.offset}:${f.length}`, f.length])).values(),
            ].reduce((n, length) => n + length, 0);

          const fieldsByRange = new Map<string, RecordFieldRange[]>();

          for (const field of range.fields) {
            const key = `${field.offset}:${field.length}:${field.digest}`,
              group = fieldsByRange.get(key) ?? [];

            group.push(field);
            fieldsByRange.set(key, group);
          }

          const decoded = new Map<string, unknown>();
          for (const group of fieldsByRange.values()) {
            const first = group[0]!,
              data = verified.data.subarray(
                first.offset - range.offset,
                first.offset - range.offset + first.length,
              ),
              values =
                reference.fieldDecoder.kind === "coalesced"
                  ? reference.fieldDecoder.decodeFields(data, group)
                  : new Map(
                      group.map((field) => [
                        field.field,
                        reference.fieldDecoder.decodeField(data, field),
                      ]),
                    );

            for (const [field, value] of values) decoded.set(field, value);
          }

          for (const field of range.fields) {
            Object.defineProperty(result, field.field, {
              value: decoded.get(field.field),
              enumerable: true,
              writable: true,
              configurable: true,
            });

            context.metrics.fieldsDecoded++;
          }
        }

        context.metrics.projectedDocumentReads++;
        estimateBytes(result, context.limits.maxQueryWorkingBytes, context.limits.maxDocumentDepth);
        context.metrics.lastMaterializationReason =
          "selected fields have lower estimated total cost";

        return result;
      } finally {
        lease.release();
      }
    } finally {
      metadataLease.release();
    }
  }
}
