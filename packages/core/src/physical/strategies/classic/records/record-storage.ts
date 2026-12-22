import { storedSchema } from "../../../../security/encrypted-document.js";
import type { RecordStorageStrategy } from "../../../contracts/record-storage-strategy.js";
import type { classicReferences } from "../references/reference-storage.js";
import { ResourceExhaustedError } from "../../../../resources/resource-manager.js";
import type {
  PhysicalCodec,
  RecordDecodingContext,
  RecordReadRepresentation,
} from "../../../contracts/physical-codec.js";
import type { PhysicalLayoutStore } from "../../../shared/layouts/layout-store.js";
import {
  RecordLifecycle,
  recordEncodingRequiresLayout,
} from "../../../shared/records/record-lifecycle.js";

export function createClassicRecords(
  references: ReturnType<typeof classicReferences>,
  codec: PhysicalCodec,
  layouts?: PhysicalLayoutStore,
): RecordStorageStrategy {
  const lifecycle = new RecordLifecycle(codec);

  async function resolveLayout(
    reference: RecordReadRepresentation | undefined,
    context?: Parameters<RecordStorageStrategy["planRead"]>[3],
  ): Promise<unknown> {
    if (reference?.representation.kind !== "layout-bound") return undefined;
    if (!codec.layouts || !layouts || !references.layoutKey)
      throw new Error("Persisted record requires an unavailable layout codec");
    return layouts.load(
      references.layoutKey(reference.representation.layoutIdentity),
      context?.signal,
      context?.storage,
      context?.resources,
    );
  }

  return Object.freeze<RecordStorageStrategy>({
    async prepareDocument(
      document,
      schema,
      previous,
      limits,
      resources,
      signal,
      policy,
      encoding,
      inputReserved = false,
    ) {
      signal?.throwIfAborted();
      const layoutRequired = recordEncodingRequiresLayout(codec);
      if (policy !== undefined && !codec.layouts)
        throw new Error("Selected codec does not support schema layouts");

      let layout: unknown;
      if (layoutRequired) {
        if (!codec.layouts) throw new Error("Selected record operation requires a layout codec");
        if (!layouts) throw new Error("Layout-dependent codec requires a storage layout manager");
        layout = (await layouts.prepare(schema, previous, policy ?? "compact", signal, resources))
          .layout;
      }
      const encoded = await lifecycle.prepare(
        document,
        schema,
        layout,
        limits,
        resources,
        signal,
        encoding,
        inputReserved ? 0 : 1,
      );
      if (encoded.representation.kind === "layout-bound" && layout === undefined)
        throw new Error("Codec returned a layout-bound record without a prepared layout");
      return encoded.bytes;
    },
    copyBytes(bytes) {
      return lifecycle.copy(bytes);
    },
    logicalBytes(bytes) {
      // Unbound byte writes come from the low-level key/value API, not document encoding.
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
    assertConversionSupported() {
      if (codec.records.capabilities().rewrite.kind !== "reencode")
        throw new Error("Record conversion requires the segmented writer encoding");
    },
    decode(bytes, maxBytes = Infinity, context?: RecordDecodingContext, resources?) {
      const binding = lifecycle.binding(bytes),
        reference: RecordReadRepresentation | undefined =
          context?.reference ??
          binding?.reference ??
          (binding?.descriptor
            ? {
                serializedSize: binding.descriptor.serializedSize,
                integrity: binding.descriptor.integrity,
                representation: binding.descriptor.representation,
              }
            : undefined),
        layout = context?.layout ?? binding?.layout,
        maximum = context?.limits?.logicalDocumentBytes ?? maxBytes,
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
      const write = lifecycle.write(bytes, document, codec.formatIdentity),
        binding = write.reference;
      return {
        cacheKey: write.cacheKey,
        // Metadata and low-level key/value writes are already encoded by their own boundary.
        workingBytes: write.workingBytes,
        encode: () => lifecycle.encodeWrite(write, document),
        reference: (data) =>
          binding
            ? references.objectKey(data, {
                serializedSize: binding.serializedSize,
                integrity: binding.integrity,
                representation: binding.representation,
              })
            : references.objectKey(
                data,
                document && codec.references.objectSuffix.kind === "supported" ? true : undefined,
              ),
      };
    },
    planRead(reference, documentLimit, storageLimit, context) {
      references.validateObjectKey(reference);
      const representation = references.recordRepresentation?.(reference);
      const makePlan = (layout?: unknown) => {
        const { operation, capabilities } = lifecycle.storageOperation(
            representation ?? reference,
            layout,
          ),
          projection = operation.kind === "authenticated-ranges" ? operation.plan : undefined,
          recordBytes = projection?.recordBytes ?? representation?.serializedSize;
        if (recordBytes !== undefined && recordBytes > storageLimit)
          throw new ResourceExhaustedError("storageReadBytes", storageLimit);
        return {
          maxBytes: recordBytes ?? storageLimit,
          capabilities,
          decoding: {
            ...(context?.schema ? { schema: context.schema } : {}),
            ...(layout === undefined ? {} : { layout }),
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
      };
      return representation?.representation.kind === "layout-bound"
        ? resolveLayout(representation, context).then(makePlan)
        : makePlan();
    },
    async verifyReference(reference, bytes, context) {
      const representation = references.recordRepresentation?.(reference),
        layout = await resolveLayout(representation, context);
      codec.records.verifyReference(representation ?? reference, bytes);
      if (representation) lifecycle.bindReference(bytes, representation, layout, reference);
      else lifecycle.bindVerifiedBytes(bytes, reference);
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
    referencedLayouts(reference) {
      const representation = references.recordRepresentation?.(reference);
      return representation?.representation.kind === "layout-bound" && references.layoutKey
        ? [references.layoutKey(representation.representation.layoutIdentity)]
        : [];
    },
    async verifyStored(reference, bytes, context) {
      references.verifyObject(reference, bytes);
      if (!references.recordRepresentation?.(reference)) return;
      await this.verifyReference(reference, bytes, context);
      await this.validateRecord(bytes, context);
    },
  });
}
