import { storedSchema } from "../../../security/encrypted-document.js";
import type {
  RecordStorageStrategy,
  RecordReadContext,
} from "../../contracts/record-storage-strategy.js";
import type { createAdaptiveReferences } from "./references.js";
import { AdaptiveLayoutStore } from "./layout-store.js";
import { ResourceExhaustedError } from "../../../resources/resource-manager.js";
import type {
  PhysicalCodec,
  RecordDecodingContext,
  RecordReadRepresentation,
} from "../../contracts/physical-codec.js";
import type {
  CollectionDefinition,
  DocumentRecord,
} from "../../../catalog/collection-schema-model.js";
import type { ResourceLimits } from "../../../resources/resource-manager.js";
import {
  RecordLifecycle,
  recordEncodingRequiresLayout,
} from "../../shared/records/record-lifecycle.js";
export function createAdaptiveRecords(
  references: ReturnType<typeof createAdaptiveReferences>,
  layouts: AdaptiveLayoutStore,
  policy: "compact" | "grouped" | "selective",
  codec: PhysicalCodec,
  observeRead?: RecordStorageStrategy["observeRead"],
  workload?: RecordStorageStrategy["workload"],
  observeWrite?: RecordStorageStrategy["observeWrite"],
): RecordStorageStrategy {
  const lifecycle = new RecordLifecycle(codec);

  const required = (bytes: Uint8Array) => {
    const value = lifecycle.binding(bytes);

    if (!value) throw new Error("APSE document has no authenticated layout binding");
    const reference =
      value.reference ??
      (value.descriptor
        ? {
            serializedSize: value.descriptor.serializedSize,
            integrity: value.descriptor.integrity,
            representation: value.descriptor.representation,
          }
        : undefined);
    if (!reference) throw new Error("APSE document has no authenticated record reference");

    return {
      reference,
      ...(value.layout === undefined ? {} : { layout: value.layout }),
      logical: value.descriptor?.logicalSize,
    };
  };

  async function resolve(
    key: string,
    context?: RecordReadContext,
  ): Promise<{ reference: RecordReadRepresentation; layout?: unknown }> {
    const descriptor = references.recordRepresentation(key);

    if (!descriptor) throw new Error("APSE document reference is missing its representation");
    if (descriptor.representation.kind === "self-describing") return { reference: descriptor };
    if (!codec.layouts) throw new Error("APSE record requires an unavailable layout codec");
    const layout = await layouts.load(
      references.layoutKey(descriptor.representation.layoutIdentity),
      context?.signal,
      context?.storage,
      context?.resources,
    );
    if (context?.entity && codec.layouts.describe(layout).entity !== context.entity)
      throw new Error("APSE record belongs to a different entity");
    return { reference: descriptor, layout };
  }

  function projectionFor(reference: RecordReadRepresentation, layout?: unknown) {
    const { operation, capabilities } = lifecycle.storageOperation(reference, layout);
    return {
      layout,
      operation,
      capabilities,
      projection: operation.kind === "authenticated-ranges" ? operation.plan : undefined,
    };
  }

  return {
    workload,
    observeWrite,
    async policyForLayout(reference, context) {
      const layout = await layouts.load(
        reference,
        context?.signal,
        context?.storage,
        context?.resources,
      );
      return codec.layouts!.describe(layout).recordPolicy;
    },
    observeRead,
    estimateRead(bytes, fields) {
      const binding = required(bytes),
        { projection } = projectionFor(binding.reference, binding.layout);

      if (!fields || !projection)
        return {
          requests: 1,
          bytes: bytes.length,
          decodedBytes: binding.logical ?? bytes.length,
        };

      const metadata = projection.decodeMetadata({
        data: bytes.subarray(0, projection.range.length),
        offset: 0,
        objectSize: bytes.length,
        version: "prepared",
        physicalBytesRead: projection.range.length,
      });

      const wanted = new Set(fields),
        ranges = new Map<string, number>();

      let decodedBytes = 0;

      for (const field of metadata.fields)
        if (wanted.has(field.field)) {
          ranges.set(`${field.offset}:${field.length}`, field.length);
          decodedBytes += field.valueLength ?? field.length;
        }

      return {
        requests: 1 + ranges.size,
        bytes: projection.range.length + [...ranges.values()].reduce((sum, size) => sum + size, 0),
        decodedBytes,
      };
    },
    copyBytes(bytes) {
      return lifecycle.copy(bytes);
    },
    logicalBytes(bytes) {
      return lifecycle.logicalSize(bytes);
    },
    retainedBytes(bytes) {
      return lifecycle.retainedBytes(bytes);
    },
    takePreparedReservation(bytes) {
      return lifecycle.takePreparationReservation(bytes);
    },
    restorePreparedReservation(bytes, reservation) {
      lifecycle.restorePreparationReservation(bytes, reservation);
    },
    discardPrepared(bytes, reservation) {
      lifecycle.discard(bytes, reservation);
    },
    releaseValidation(bytes) {
      lifecycle.releaseValidation(bytes);
    },
    async prepareDocument(
      document,
      schema,
      previous,
      limits,
      resources,
      signal,
      requestedPolicy,
      encoding,
      inputReserved = false,
    ) {
      const capability = codec.records.capabilities().encode,
        layoutRequired = capability.kind === "schema-dependent" && capability.layoutRequired,
        preparedLayout = layoutRequired
          ? (
              await layouts.prepare(
                schema,
                previous,
                requestedPolicy ?? (previous ? undefined : policy),
                signal,
                resources,
              )
            ).layout
          : undefined;

      const encoded = await lifecycle.prepare(
        document,
        schema,
        preparedLayout,
        limits,
        resources,
        signal,
        encoding,
        inputReserved ? 0 : 8,
      );
      if (encoded.representation.kind === "layout-bound" && preparedLayout === undefined)
        throw new Error("Codec returned a layout-bound record without a prepared layout");
      return encoded.bytes;
    },
    decode(bytes, maximum = Infinity, context?: RecordDecodingContext, resources?) {
      const binding = required(bytes);
      const logicalMaximum = context?.limits?.logicalDocumentBytes ?? maximum;

      if (binding.logical !== undefined && binding.logical > logicalMaximum)
        throw new ResourceExhaustedError("documentBytes", logicalMaximum);

      return lifecycle.decode(
        bytes,
        {
          ...context,
          ...((context?.layout ?? binding.layout)
            ? { layout: context?.layout ?? binding.layout }
            : {}),
          ...((context?.reference ?? binding.reference)
            ? { reference: context?.reference ?? binding.reference }
            : {}),
        },
        logicalMaximum,
        resources,
      );
    },
    planWrite(bytes, document) {
      if (document) required(bytes);
      const write = lifecycle.write(bytes, document, codec.formatIdentity),
        reference = write.reference;

      return {
        cacheKey: write.cacheKey,
        workingBytes: write.workingBytes,
        encode: () => lifecycle.encodeWrite(write, document),
        reference: (data) =>
          reference?.representation.kind === "layout-bound"
            ? references.recordKey(data, reference)
            : references.objectKey(data, reference),
      };
    },
    async planRead(key, documentLimit, storageLimit, context) {
      const bound = await resolve(key, context);
      const { layout, projection, capabilities } = projectionFor(bound.reference, bound.layout);
      const recordBytes = projection?.recordBytes ?? bound.reference.serializedSize;
      if (recordBytes > storageLimit)
        throw new ResourceExhaustedError("storageReadBytes", storageLimit);

      return {
        maxBytes: recordBytes,
        capabilities,
        decoding: {
          ...(context?.schema ? { schema: context.schema } : {}),
          ...(layout === undefined ? {} : { layout }),
          reference: bound.reference,
          authenticatedReference: key,
          limits: {
            logicalDocumentBytes: documentLimit,
            persistedBytes: storageLimit,
            structuralBytes: documentLimit * 16 + (context?.limits?.structuralDepth ?? 64) * 128,
            ...(context?.limits?.structuralDepth === undefined
              ? {}
              : { structuralDepth: context.limits.structuralDepth }),
          },
        },
        ...(projection ? { projection } : {}),
      };
    },
    async verifyReference(key, bytes, context) {
      const bound = await resolve(key, context);

      codec.records.verifyReference(bound.reference, bytes);
      lifecycle.bindReference(bytes, bound.reference, bound.layout, key);
    },
    async validateRecord(bytes, context) {
      const binding = lifecycle.binding(bytes),
        decoding: RecordDecodingContext = {
          ...(context?.schema ? { schema: context.schema } : {}),
          ...((context?.layout ?? binding?.layout)
            ? { layout: context?.layout ?? binding?.layout }
            : {}),
          ...((context?.reference ?? binding?.reference)
            ? { reference: context?.reference ?? binding?.reference }
            : {}),
          ...(context?.limits ? { limits: context.limits } : {}),
          ...((context?.authenticatedReference ?? binding?.authenticatedReference)
            ? {
                authenticatedReference:
                  context?.authenticatedReference ?? binding?.authenticatedReference,
              }
            : {}),
        };
      lifecycle.validate(bytes, decoding, context?.resources);
    },
    referencedLayouts(key) {
      const ref = references.recordRepresentation(key);
      return ref?.representation.kind === "layout-bound"
        ? [references.layoutKey(ref.representation.layoutIdentity)]
        : [];
    },
    async verifyStored(key, bytes, context) {
      references.verifyObject(key, bytes);
      if (!references.recordRepresentation(key)) return;
      await this.verifyReference(key, bytes, context);
      await this.validateRecord(bytes, context);
    },
    assertConversionSupported() {
      throw new Error("APSE reorganization requires an explicit physical operation");
    },
  };
}

/** Record adapter for codecs whose representation does not depend on persisted layouts. */
export function createAdaptivePlainRecords(
  references: ReturnType<typeof createAdaptiveReferences>,
  codec: PhysicalCodec,
  observeRead?: RecordStorageStrategy["observeRead"],
  workload?: RecordStorageStrategy["workload"],
  observeWrite?: RecordStorageStrategy["observeWrite"],
): RecordStorageStrategy {
  if (recordEncodingRequiresLayout(codec))
    throw new TypeError("Record encoding requires the layout-backed record adapter");
  const lifecycle = new RecordLifecycle(codec);
  return Object.freeze<RecordStorageStrategy>({
    workload,
    observeRead,
    observeWrite,
    copyBytes(bytes) {
      return lifecycle.copy(bytes);
    },
    logicalBytes(bytes) {
      // Unbound byte writes are opaque key/value payloads, not codec records.
      return lifecycle.logicalSize(bytes);
    },
    retainedBytes(bytes) {
      return lifecycle.retainedBytes(bytes);
    },
    takePreparedReservation(bytes) {
      return lifecycle.takePreparationReservation(bytes);
    },
    restorePreparedReservation(bytes, reservation) {
      lifecycle.restorePreparationReservation(bytes, reservation);
    },
    discardPrepared(bytes, reservation) {
      lifecycle.discard(bytes, reservation);
    },
    releaseValidation(bytes) {
      lifecycle.releaseValidation(bytes);
    },
    async prepareDocument(
      document: DocumentRecord,
      schema: CollectionDefinition,
      _previous,
      limits: Readonly<ResourceLimits>,
      resources,
      signal,
      _policy,
      encoding,
      inputReserved = false,
    ) {
      return (
        await lifecycle.prepare(
          document,
          schema,
          undefined,
          limits,
          resources,
          signal,
          encoding,
          inputReserved ? 0 : 2,
        )
      ).bytes;
    },
    assertConversionSupported() {
      throw new Error("This record codec does not support physical layout conversion");
    },
    decode(bytes, maxBytes = Infinity, context?: RecordDecodingContext, resources?) {
      const binding = lifecycle.binding(bytes);
      const maximum = context?.limits?.logicalDocumentBytes ?? maxBytes;
      if (binding?.descriptor && binding.descriptor.logicalSize > maximum)
        throw new ResourceExhaustedError("documentBytes", maxBytes);
      const reference =
        context?.reference ??
        binding?.reference ??
        (binding?.descriptor
          ? {
              serializedSize: binding.descriptor.serializedSize,
              integrity: binding.descriptor.integrity,
              representation: binding.descriptor.representation,
            }
          : undefined);
      const layout = context?.layout ?? binding?.layout,
        document = lifecycle.decode(
          bytes,
          {
            ...context,
            ...(layout === undefined ? {} : { layout }),
            ...(reference === undefined ? {} : { reference }),
          },
          maximum,
          resources,
        );
      if (
        codec.records.logicalSize(
          document,
          context?.schema && storedSchema(context.schema),
          layout,
        ) > maximum
      )
        throw new ResourceExhaustedError("documentBytes", maxBytes);
      return document;
    },
    planWrite(bytes, document) {
      const write = lifecycle.write(bytes, document, codec.formatIdentity);
      return {
        cacheKey: write.cacheKey,
        workingBytes: write.workingBytes,
        encode: () => lifecycle.encodeWrite(write, document),
        reference: (data) => references.objectKey(data, write.reference),
      };
    },
    planRead(reference, documentLimit, storageLimit, context) {
      references.validateObjectKey(reference);
      const representation = references.recordRepresentation(reference),
        { operation, capabilities } = lifecycle.storageOperation(representation ?? reference),
        projection = operation.kind === "authenticated-ranges" ? operation.plan : undefined,
        recordBytes = projection?.recordBytes ?? representation?.serializedSize;
      if (recordBytes !== undefined && recordBytes > storageLimit)
        throw new ResourceExhaustedError("storageReadBytes", storageLimit);
      return {
        maxBytes: recordBytes ?? storageLimit,
        capabilities,
        decoding: {
          ...(context?.schema ? { schema: context.schema } : {}),
          ...(representation ? { reference: representation } : {}),
          authenticatedReference: reference,
          limits: {
            logicalDocumentBytes: documentLimit,
            persistedBytes: storageLimit,
            structuralBytes: documentLimit * 16 + (context?.limits?.structuralDepth ?? 64) * 128,
            ...(context?.limits?.structuralDepth === undefined
              ? {}
              : { structuralDepth: context.limits.structuralDepth }),
          },
        },
        ...(projection ? { projection } : {}),
      };
    },
    verifyReference(reference, bytes, context) {
      references.verifyObject(reference, bytes);
      const representation = references.recordRepresentation(reference);
      if (representation) {
        if (representation.representation.kind === "layout-bound")
          throw new Error("APSE record requires a layout-backed record adapter");
        codec.records.verifyReference(representation, bytes);
        lifecycle.bindReference(bytes, representation, undefined, reference);
      } else lifecycle.bindVerifiedBytes(bytes, reference);
    },
    async validateRecord(bytes, context) {
      const binding = lifecycle.binding(bytes),
        decoding: RecordDecodingContext = {
          ...(context?.schema ? { schema: context.schema } : {}),
          ...((context?.layout ?? binding?.layout)
            ? { layout: context?.layout ?? binding?.layout }
            : {}),
          ...((context?.reference ?? binding?.reference)
            ? { reference: context?.reference ?? binding?.reference }
            : {}),
          ...(context?.limits ? { limits: context.limits } : {}),
          ...((context?.authenticatedReference ?? binding?.authenticatedReference)
            ? {
                authenticatedReference:
                  context?.authenticatedReference ?? binding?.authenticatedReference,
              }
            : {}),
        };
      lifecycle.validate(bytes, decoding, context?.resources);
    },
    async verifyStored(reference, bytes, context) {
      references.verifyObject(reference, bytes);
      if (!references.recordRepresentation(reference)) return;
      await this.verifyReference(reference, bytes, context);
      await this.validateRecord(bytes, context);
    },
  });
}
