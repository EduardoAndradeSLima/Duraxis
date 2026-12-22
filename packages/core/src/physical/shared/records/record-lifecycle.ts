import { storedSchema } from "../../../security/encrypted-document.js";
import type {
  CollectionDefinition,
  DocumentRecord,
} from "../../../catalog/collection-schema-model.js";
import type {
  PhysicalCodec,
  RecordDecodingContext,
  RecordEncodingDescriptor,
} from "../../contracts/physical-codec.js";
import type {
  RecordReadRepresentation,
  RecordValidationResult,
} from "../../contracts/physical-codec.js";
import type {
  ResourceLimits,
  ResourceReservation,
  ResourceScope,
} from "../../../resources/resource-manager.js";
import { estimateBytes, ResourceExhaustedError } from "../../../resources/resource-manager.js";
import { sha256 } from "../../../integrity/integrity.js";
import {
  validateRecordCapabilities,
  validateRecordDescriptor,
  validateRecordStorageOperation,
  validateRecordValidationResult,
} from "../codec-runtime-validation.js";

export interface PreparedRecordBinding {
  readonly descriptor?: RecordEncodingDescriptor;
  readonly reference?: RecordReadRepresentation;
  readonly layout?: unknown;
  readonly authenticatedReference?: string;
  readonly verifiedBytesDigest?: string;
  readonly validatedDocument?: DocumentRecord;
  readonly validationContext?: RecordDecodingContext;
  readonly preparationReservation?: ResourceReservation;
  readonly validationReservation?: ResourceReservation;
}

export interface PersistedRecordWrite {
  readonly sourceBytes: Uint8Array;
  readonly descriptor?: RecordEncodingDescriptor;
  readonly reference?: RecordReadRepresentation;
  readonly authenticatedReference?: string;
  readonly cacheKey: string;
  readonly workingBytes: number;
  readonly sourceDigest: string;
}

export function recordEncodingRequiresLayout(codec: PhysicalCodec): boolean {
  const operation = codec.records.capabilities().encode;
  return operation.kind === "schema-dependent" && operation.layoutRequired;
}

function validateResourceBounds(
  bounds: ReturnType<PhysicalCodec["records"]["resourceBounds"]>,
): void {
  if (Object.values(bounds).some((value) => !Number.isSafeInteger(value) || value < 0))
    throw new TypeError("Codec returned invalid record resource bounds");
}

/** Shared codec-owned record lifecycle used by physical strategies. */
export class RecordLifecycle {
  readonly #codec: PhysicalCodec;
  readonly #bindings = new WeakMap<Uint8Array, PreparedRecordBinding>();

  constructor(codec: PhysicalCodec) {
    this.#codec = codec;
  }

  async prepare(
    document: DocumentRecord,
    schema: CollectionDefinition,
    layout: unknown,
    limits: Readonly<ResourceLimits>,
    resources?: ResourceScope,
    signal?: AbortSignal,
    encoding?: { readonly bytes: number; readonly depth: number },
    workingMultiplier = 2,
  ): Promise<RecordEncodingDescriptor> {
    signal?.throwIfAborted();
    const estimated = estimateBytes(
      document,
      limits.maxTransactionWorkingBytes,
      limits.maxDocumentDepth,
    );
    if (
      encoding &&
      (!Number.isSafeInteger(encoding.bytes) ||
        encoding.bytes < 0 ||
        !Number.isSafeInteger(encoding.depth) ||
        encoding.depth < 0)
    )
      throw new TypeError("Record encoding size and depth must be nonnegative safe integers");
    const bounds = this.#codec.records.resourceBounds(estimated, encoding?.bytes);
    validateResourceBounds(bounds);
    const reservationBytes =
      estimated * workingMultiplier +
      bounds.retainedBytes +
      bounds.preparationWorkingBytes +
      bounds.finalizationWorkingBytes;
    if (!Number.isSafeInteger(reservationBytes))
      throw new TypeError("Codec returned invalid record resource bounds");
    const reservation = resources?.reserve({ workingBytes: reservationBytes });
    let retained = false;
    try {
      const descriptor = this.#codec.records.encodeDetailed(
        document,
        storedSchema(schema),
        layout,
        limits,
        encoding,
      );
      validateRecordDescriptor(this.#codec, descriptor, layout);
      if (!Number.isSafeInteger(descriptor.logicalSize) || descriptor.logicalSize < 0)
        throw new TypeError("Codec returned invalid logical record size");
      if (descriptor.logicalSize > limits.maxDocumentBytes)
        throw new ResourceExhaustedError("documentBytes", limits.maxDocumentBytes);
      if (
        !Number.isSafeInteger(descriptor.preparedSize) ||
        descriptor.preparedSize < 0 ||
        descriptor.preparedSize !== descriptor.bytes.byteLength
      )
        throw new Error("Codec returned inconsistent prepared record size");
      if (
        !Number.isSafeInteger(descriptor.serializedSize) ||
        descriptor.serializedSize < 0 ||
        descriptor.serializedSize !== descriptor.persistedBytes.byteLength
      )
        throw new Error("Codec returned inconsistent persisted record size");
      if (descriptor.serializedSize > limits.maxStorageReadBytes)
        throw new ResourceExhaustedError("storageReadBytes", limits.maxStorageReadBytes);
      const retainedBytes = this.#descriptorRetainedBytes(descriptor);
      if (retainedBytes > bounds.retainedBytes)
        throw new TypeError("Codec exceeded its declared retained record resource bound");
      reservation?.resize({ workingBytes: retainedBytes });
      this.bind(descriptor.bytes, descriptor, layout, reservation);
      retained = true;
      return descriptor;
    } finally {
      if (!retained) reservation?.release();
    }
  }

  storageOperation(reference: string | RecordReadRepresentation, layout?: unknown) {
    const capabilities = this.#codec.records.capabilities(
        typeof reference === "string" ? undefined : reference.representation,
        layout,
      ),
      operation = this.#codec.records.planStorageRead(reference, layout);
    validateRecordCapabilities(capabilities, this.#codec.layouts !== undefined);
    validateRecordStorageOperation(
      operation,
      capabilities,
      typeof reference === "string" ? undefined : reference,
    );
    return { capabilities, operation };
  }

  bind(
    bytes: Uint8Array,
    descriptor: RecordEncodingDescriptor,
    layout?: unknown,
    preparationReservation?: ResourceReservation,
  ): void {
    this.#bindings.set(bytes, {
      descriptor,
      reference: {
        serializedSize: descriptor.serializedSize,
        integrity: descriptor.integrity,
        representation: descriptor.representation,
      },
      ...(layout === undefined ? {} : { layout }),
      ...(preparationReservation ? { preparationReservation } : {}),
    });
  }

  takePreparationReservation(bytes: Uint8Array): ResourceReservation | undefined {
    const binding = this.#bindings.get(bytes);
    if (!binding?.preparationReservation) return undefined;
    this.#bindings.set(bytes, { ...binding, preparationReservation: undefined });
    return binding.preparationReservation;
  }

  restorePreparationReservation(bytes: Uint8Array, reservation: ResourceReservation): void {
    const binding = this.#bindings.get(bytes);
    if (!binding) throw new Error("Prepared record binding was lost during staging");
    this.#bindings.set(bytes, { ...binding, preparationReservation: reservation });
  }

  discard(bytes: Uint8Array, reservation?: ResourceReservation): void {
    const binding = this.#bindings.get(bytes);
    reservation?.release();
    binding?.preparationReservation?.release();
    binding?.validationReservation?.release();
    this.#bindings.delete(bytes);
  }

  releaseValidation(bytes: Uint8Array): void {
    const binding = this.#bindings.get(bytes);
    binding?.validationReservation?.release();
    if (binding)
      this.#bindings.set(bytes, {
        ...binding,
        validatedDocument: undefined,
        validationContext: undefined,
        validationReservation: undefined,
      });
  }

  retainedBytes(bytes: Uint8Array): number {
    const binding = this.#bindings.get(bytes);
    if (!binding?.descriptor) return bytes.buffer.byteLength;
    const arrays = [bytes, binding.descriptor.bytes, binding.descriptor.persistedBytes],
      buffers = new Set(arrays.map((array) => array.buffer));
    let size = [...buffers].reduce((total, buffer) => total + buffer.byteLength, 0);
    size += estimateBytes({
      representation: binding.descriptor.representation,
      integrity: binding.descriptor.integrity,
      layoutIdentity:
        binding.descriptor.representation.kind === "layout-bound"
          ? binding.descriptor.representation.layoutIdentity
          : binding.descriptor.representation.formatIdentity,
    });
    if (binding.validatedDocument)
      size += estimateBytes(binding.validatedDocument, Number.MAX_SAFE_INTEGER);
    return size;
  }

  bindReference(
    bytes: Uint8Array,
    reference: RecordReadRepresentation,
    layout?: unknown,
    authenticatedReference?: string,
  ): void {
    const current = this.#bindings.get(bytes);
    current?.validationReservation?.release();
    this.#bindings.set(bytes, {
      ...(current?.descriptor ? { descriptor: current.descriptor } : {}),
      reference,
      ...(layout === undefined ? {} : { layout }),
      ...(authenticatedReference === undefined ? {} : { authenticatedReference }),
      verifiedBytesDigest: sha256(bytes),
    });
  }

  bindVerifiedBytes(bytes: Uint8Array, authenticatedReference?: string): void {
    const current = this.#bindings.get(bytes);
    current?.validationReservation?.release();
    this.#bindings.set(bytes, {
      ...current,
      ...(authenticatedReference === undefined ? {} : { authenticatedReference }),
      verifiedBytesDigest: sha256(bytes),
    });
  }

  bindValidation(
    bytes: Uint8Array,
    validation: RecordValidationResult,
    context: RecordDecodingContext,
    reservation?: ResourceReservation,
  ): void {
    if (validation.kind !== "decoded-document") {
      reservation?.release();
      return;
    }
    const current = this.#bindings.get(bytes);
    if (!current || current.verifiedBytesDigest !== sha256(bytes))
      throw new Error("Record validation evidence is not bound to the verified bytes");
    current.validationReservation?.release();
    this.#bindings.set(bytes, {
      ...current,
      validatedDocument: validation.document,
      validationContext: context,
      ...(reservation ? { validationReservation: reservation } : {}),
    });
  }

  validate(bytes: Uint8Array, context: RecordDecodingContext, resources?: ResourceScope): void {
    context = recordContext(context);
    const logicalBytes =
        context.limits?.logicalDocumentBytes ??
        this.#bindings.get(bytes)?.descriptor?.logicalSize ??
        bytes.byteLength,
      bounds = this.#codec.records.resourceBounds(logicalBytes, bytes.byteLength),
      _validatedBounds = validateResourceBounds(bounds),
      reservation = resources?.reserve({ workingBytes: bounds.verificationWorkingBytes });
    let retained = false;
    try {
      const validation = this.#codec.records.validate(bytes, context);
      validateRecordValidationResult(validation);
      if (validation.kind === "decoded-document") {
        const decodedLogicalBytes = this.#codec.records.logicalSize(
          validation.document,
          context.schema,
          context.layout,
        );
        if (!Number.isSafeInteger(decodedLogicalBytes) || decodedLogicalBytes < 0)
          throw new TypeError("Codec returned invalid logical record size");
        if (decodedLogicalBytes > (context.limits?.logicalDocumentBytes ?? Infinity))
          throw new ResourceExhaustedError(
            "documentBytes",
            context.limits?.logicalDocumentBytes ?? Infinity,
          );
        const structuralBytes =
            context.limits?.structuralBytes ??
            (context.limits?.logicalDocumentBytes ?? logicalBytes) * 16 +
              (context.limits?.structuralDepth ?? 64) * 128,
          structuralDepth = context.limits?.structuralDepth ?? 64,
          retainedBytes = estimateBytes(validation.document, structuralBytes, structuralDepth);
        if (retainedBytes > bounds.verificationWorkingBytes)
          throw new TypeError("Codec exceeded its declared verification working-memory bound");
        if (reservation) {
          reservation.resize({ workingBytes: retainedBytes });
          this.bindValidation(bytes, validation, context, reservation);
          retained = true;
        }
      } else this.bindValidation(bytes, validation, context);
    } finally {
      if (!retained) reservation?.release();
    }
  }

  decode(
    bytes: Uint8Array,
    context: RecordDecodingContext,
    maximum: number,
    resources?: ResourceScope,
  ): DocumentRecord {
    context = recordContext(context);
    const validated = this.takeValidatedDocument(bytes, context);
    if (validated) return validated;
    const logicalBound = context.limits?.logicalDocumentBytes ?? maximum,
      bounds = this.#codec.records.resourceBounds(
        Number.isSafeInteger(logicalBound) && logicalBound >= 0 ? logicalBound : bytes.byteLength,
        bytes.byteLength,
      ),
      _validatedBounds = validateResourceBounds(bounds),
      reservation = resources?.reserve({ workingBytes: bounds.decodingWorkingBytes });
    try {
      const document = this.#codec.records.decode(
        bytes,
        context.schema,
        context.layout,
        context.limits?.logicalDocumentBytes ?? maximum,
        context.reference,
        context,
      );
      const logicalBytes = this.#codec.records.logicalSize(
        document,
        context.schema,
        context.layout,
      );
      if (!Number.isSafeInteger(logicalBytes) || logicalBytes < 0)
        throw new TypeError("Codec returned invalid logical record size");
      if (logicalBytes > (context.limits?.logicalDocumentBytes ?? maximum))
        throw new ResourceExhaustedError(
          "documentBytes",
          context.limits?.logicalDocumentBytes ?? maximum,
        );
      estimateBytes(
        document,
        context.limits?.structuralBytes ?? bounds.verificationWorkingBytes,
        context.limits?.structuralDepth ?? 64,
      );
      return document;
    } finally {
      reservation?.release();
    }
  }

  takeValidatedDocument(
    bytes: Uint8Array,
    context?: RecordDecodingContext,
  ): DocumentRecord | undefined {
    const current = this.#bindings.get(bytes);
    if (!current?.validatedDocument) return undefined;
    if (current.verifiedBytesDigest !== sha256(bytes))
      throw new Error("Verified record bytes changed after validation");
    if (context && !this.#sameDecodingContext(current.validationContext, context)) return undefined;
    current.validationReservation?.release();
    this.#bindings.set(bytes, {
      ...current,
      validatedDocument: undefined,
      validationReservation: undefined,
    });
    return current.validatedDocument;
  }

  #sameDecodingContext(
    validated: RecordDecodingContext | undefined,
    requested: RecordDecodingContext,
  ): boolean {
    if (!validated) return false;
    if (
      requested.authenticatedReference !== undefined &&
      requested.authenticatedReference !== validated.authenticatedReference
    )
      return false;
    if (requested.schema !== undefined && requested.schema !== validated.schema) return false;
    if (requested.layout !== undefined) {
      const validatedLayoutIdentity =
          validated.layout !== undefined
            ? this.#codec.layouts?.identity(validated.layout)
            : undefined,
        requestedLayoutIdentity = this.#codec.layouts?.identity(requested.layout);
      if (validatedLayoutIdentity !== undefined && requestedLayoutIdentity !== undefined) {
        if (validatedLayoutIdentity !== requestedLayoutIdentity) return false;
      } else if (requested.layout !== validated.layout) return false;
    }
    if (
      requested.reference !== undefined &&
      JSON.stringify(requested.reference) !== JSON.stringify(validated.reference)
    )
      return false;
    if (
      requested.limits?.logicalDocumentBytes !== undefined &&
      requested.limits.logicalDocumentBytes !== validated.limits?.logicalDocumentBytes
    )
      return false;
    if (
      requested.limits?.persistedBytes !== undefined &&
      requested.limits.persistedBytes !== validated.limits?.persistedBytes
    )
      return false;
    if (
      requested.limits?.structuralBytes !== undefined &&
      requested.limits.structuralBytes !== validated.limits?.structuralBytes
    )
      return false;
    if (
      requested.limits?.structuralDepth !== undefined &&
      requested.limits.structuralDepth !== validated.limits?.structuralDepth
    )
      return false;
    return true;
  }

  binding(bytes: Uint8Array): PreparedRecordBinding | undefined {
    return this.#bindings.get(bytes);
  }

  copy(bytes: Uint8Array): Uint8Array {
    const copy = new Uint8Array(bytes);
    const binding = this.#bindings.get(bytes);
    if (binding) {
      const { preparationReservation: _reservation, ...copied } = binding;
      this.#bindings.set(copy, copied);
    }
    return copy;
  }

  logicalSize(bytes: Uint8Array): number {
    return this.#bindings.get(bytes)?.descriptor?.logicalSize ?? bytes.byteLength;
  }

  write(bytes: Uint8Array, document: boolean, identity: string): PersistedRecordWrite {
    const binding = document ? this.#bindings.get(bytes) : undefined,
      descriptor = binding?.descriptor,
      reference = binding?.reference,
      authenticatedReference = binding?.authenticatedReference,
      sourceBytes = descriptor?.persistedBytes ?? bytes,
      sourceDigest = sha256(sourceBytes);
    const finalizationBytes =
        descriptor || reference || authenticatedReference || !document
          ? 0
          : this.#codec.records.finalizationWorkingBytes(sourceBytes),
      workingBytes = sourceBytes.byteLength + finalizationBytes + 512;
    if (
      !Number.isSafeInteger(finalizationBytes) ||
      finalizationBytes < 0 ||
      !Number.isSafeInteger(workingBytes)
    )
      throw new TypeError("Codec returned invalid finalization resource bounds");
    const descriptorIdentity = JSON.stringify([
      reference ?? null,
      authenticatedReference ?? null,
      descriptor?.representation ?? null,
    ]);

    return {
      sourceBytes,
      ...(descriptor ? { descriptor } : {}),
      ...(reference ? { reference } : {}),
      ...(authenticatedReference ? { authenticatedReference } : {}),
      workingBytes,
      sourceDigest,
      cacheKey: `${identity}:${sourceDigest}:${sha256(new TextEncoder().encode(descriptorIdentity))}`,
    };
  }

  encodeWrite(write: PersistedRecordWrite, document: boolean): Uint8Array {
    if (sha256(write.sourceBytes) !== write.sourceDigest)
      throw new Error("Record write source changed after its plan was created");
    const finalized =
      write.descriptor || write.reference || write.authenticatedReference
        ? write.sourceBytes
        : document
          ? this.#codec.records.finalize(write.sourceBytes)
          : write.sourceBytes;
    if (!(finalized instanceof Uint8Array))
      throw new TypeError("RecordCodec.finalize() must return Uint8Array bytes");
    return new Uint8Array(finalized);
  }

  #descriptorRetainedBytes(descriptor: RecordEncodingDescriptor): number {
    const arrays = [descriptor.bytes, descriptor.persistedBytes],
      buffers = new Set(arrays.map((array) => array.buffer));
    return (
      [...buffers].reduce((total, buffer) => total + buffer.byteLength, 0) +
      estimateBytes({
        representation: descriptor.representation,
        integrity: descriptor.integrity,
        layoutIdentity:
          descriptor.representation.kind === "layout-bound"
            ? descriptor.representation.layoutIdentity
            : descriptor.representation.formatIdentity,
      })
    );
  }
}

function recordContext(context: RecordDecodingContext): RecordDecodingContext {
  if (!context.schema) return context;
  const schema = storedSchema(context.schema);
  return schema === context.schema ? context : { ...context, schema };
}
