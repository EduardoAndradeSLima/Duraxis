import type {
  PhysicalCodec,
  RecordCodecCapabilities,
  RecordEncodingDescriptor,
  RecordReadRepresentation,
  RecordEncodingRepresentation,
  RecordStorageReadOperation,
} from "../contracts/physical-codec.js";
import { sha256 } from "../../integrity/integrity.js";

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeSize(value: unknown, label: string, allowZero = true): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < (allowZero ? 0 : 1))
    throw new TypeError(
      `${label} must be a ${allowZero ? "nonnegative" : "positive"} safe integer`,
    );
}

function digest(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
    throw new TypeError(`${label} must be a lowercase SHA-256 digest`);
}

function identity(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value))
    throw new TypeError(`${label} must be a nonempty stable format identity`);
}

function isRepresentation(value: unknown): value is RecordEncodingRepresentation {
  if (!object(value)) return false;
  if (value.kind === "self-describing")
    return (
      (value.formatIdentity === undefined ||
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(String(value.formatIdentity))) &&
      (value.selectiveRead === undefined || object(value.selectiveRead))
    );
  return (
    value.kind === "layout-bound" &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(String(value.layoutIdentity)) &&
    Number.isSafeInteger(value.metadataBytes) &&
    (value.metadataBytes as number) > 0 &&
    (value.metadataDigest === undefined || /^[a-f0-9]{64}$/.test(String(value.metadataDigest))) &&
    (value.selectiveRead === undefined || object(value.selectiveRead))
  );
}

export function validateRecordCapabilities(
  value: unknown,
  hasLayouts: boolean,
  label = "RecordCodec.capabilities()",
): asserts value is RecordCodecCapabilities {
  if (!object(value)) throw new TypeError(`${label} must return an operation descriptor`);
  const encode = value.encode,
    decode = value.decode,
    validation = value.validation,
    fieldDecode = value.fieldDecode,
    fieldRead = value.fieldRead,
    rewrite = value.rewrite,
    sizes = value.sizes;
  if (
    !object(encode) ||
    (encode.kind !== "schema-independent" && encode.kind !== "schema-dependent")
  )
    throw new TypeError(`${label}.encode has an unsupported discriminant`);
  if (encode.kind === "schema-dependent" && typeof encode.layoutRequired !== "boolean")
    throw new TypeError(`${label}.encode.layoutRequired must be boolean`);
  if (
    !object(decode) ||
    decode.kind !== "complete-record" ||
    typeof decode.layoutRequired !== "boolean"
  )
    throw new TypeError(`${label}.decode has an unsupported discriminant`);
  if (
    !object(validation) ||
    (validation.kind !== "decode-once" && validation.kind !== "independent-structure")
  )
    throw new TypeError(`${label}.validation has an unsupported discriminant`);
  if (!object(fieldDecode)) throw new TypeError(`${label}.fieldDecode is missing`);
  if (
    fieldDecode.kind !== "whole-record-projection" &&
    fieldDecode.kind !== "serialized-field-selective" &&
    fieldDecode.kind !== "unsupported"
  )
    throw new TypeError(`${label}.fieldDecode has an unsupported discriminant`);
  if (
    fieldDecode.kind === "serialized-field-selective" &&
    typeof fieldDecode.layoutRequired !== "boolean"
  )
    throw new TypeError(`${label}.fieldDecode.layoutRequired must be boolean`);
  if (!object(fieldRead)) throw new TypeError(`${label}.fieldRead is missing`);
  if (
    fieldRead.kind !== "whole-record" &&
    fieldRead.kind !== "storage-ranges" &&
    fieldRead.kind !== "unsupported"
  )
    throw new TypeError(`${label}.fieldRead has an unsupported discriminant`);
  if (
    fieldRead.kind === "storage-ranges" &&
    fieldRead.authentication !== "none" &&
    fieldRead.authentication !== "per-field"
  )
    throw new TypeError(`${label}.fieldRead.authentication has an unsupported discriminant`);
  if (!object(rewrite) || (rewrite.kind !== "unsupported" && rewrite.kind !== "reencode"))
    throw new TypeError(`${label}.rewrite has an unsupported discriminant`);
  if (!object(sizes) || sizes.serialized !== true || sizes.logical !== true)
    throw new TypeError(`${label}.sizes must provide serialized and logical measurements`);
  const layoutRequired =
    (encode.kind === "schema-dependent" && encode.layoutRequired) ||
    decode.layoutRequired ||
    (fieldDecode.kind === "serialized-field-selective" && fieldDecode.layoutRequired);
  if (layoutRequired && !hasLayouts)
    throw new TypeError(`${label} requires layout operations but PhysicalCodec.layouts is absent`);
}

export function validateRecordDescriptor(
  codec: PhysicalCodec,
  value: unknown,
  layout?: unknown,
): asserts value is RecordEncodingDescriptor {
  if (!object(value)) throw new TypeError("RecordCodec.encodeDetailed() must return a descriptor");
  if (!(value.bytes instanceof Uint8Array) || !(value.persistedBytes instanceof Uint8Array))
    throw new TypeError("Record descriptor bytes and persistedBytes must be Uint8Array values");
  safeSize(value.logicalSize, "Record descriptor logicalSize");
  safeSize(value.preparedSize, "Record descriptor preparedSize");
  safeSize(value.serializedSize, "Record descriptor serializedSize");
  if (value.preparedSize !== value.bytes.byteLength)
    throw new TypeError("Record descriptor preparedSize disagrees with prepared bytes");
  if (value.serializedSize !== value.persistedBytes.byteLength)
    throw new TypeError("Record descriptor serializedSize disagrees with persisted bytes");
  if (!object(value.integrity) || value.integrity.algorithm !== "sha-256")
    throw new TypeError("Record descriptor integrity must declare sha-256");
  digest(value.integrity.digest, "Record descriptor integrity.digest");
  if (sha256(value.persistedBytes) !== value.integrity.digest)
    throw new Error("Record descriptor integrity does not authenticate persistedBytes");
  if (!isRepresentation(value.representation))
    throw new TypeError("Record descriptor representation is missing or malformed");
  if (value.representation.kind === "self-describing") {
    // A codec may emit multiple self-describing representations. Their identities
    // are representation identities and need not equal the codec's composition id.
    if (value.representation.formatIdentity !== undefined)
      identity(
        value.representation.formatIdentity,
        "Self-describing representation formatIdentity",
      );
    if (value.representation.selectiveRead)
      validateRangeDirectory(value.representation.selectiveRead, value.serializedSize);
  } else if (value.representation.kind === "layout-bound") {
    if (!codec.layouts) throw new Error("Layout-bound record requires PhysicalCodec.layouts");
    safeSize(value.representation.metadataBytes, "Layout-bound metadataBytes", false);
    if (value.representation.metadataBytes > value.serializedSize)
      throw new RangeError("Layout-bound metadataBytes exceeds persisted record size");
    if (value.representation.metadataDigest !== undefined)
      digest(value.representation.metadataDigest, "Layout-bound metadataDigest");
    if (layout === undefined) throw new Error("Layout-bound record has no compiled layout binding");
    const identity = codec.layouts.identity(layout);
    if (typeof identity !== "string" || identity !== value.representation.layoutIdentity)
      throw new Error("Record descriptor layout identity conflicts with its compiled layout");
    if (value.representation.selectiveRead)
      validateRangeDirectory(value.representation.selectiveRead, value.serializedSize);
  } else throw new TypeError("Record descriptor representation has an unsupported discriminant");
  validateRecordCapabilities(
    codec.records.capabilities(value.representation, layout),
    codec.layouts !== undefined,
    "RecordCodec.capabilities(representation)",
  );
}

export function validateRangeDirectory(value: unknown, serializedSize: number): void {
  if (!object(value) || value.kind !== "authenticated-directory")
    throw new TypeError("Selective-read directory has an unsupported discriminant");
  safeSize(value.offset, "Selective-read directory offset");
  safeSize(value.length, "Selective-read directory length", false);
  digest(value.digest, "Selective-read directory digest");
  if (
    !Number.isSafeInteger(value.offset + value.length) ||
    value.offset + value.length > serializedSize
  )
    throw new RangeError("Selective-read directory exceeds persisted record bytes");
}

export function validateRecordStorageOperation(
  operation: unknown,
  capabilities: RecordCodecCapabilities,
  reference?: RecordReadRepresentation,
): asserts operation is RecordStorageReadOperation {
  if (!object(operation))
    throw new TypeError("RecordCodec.planStorageRead() must return an operation");
  if (operation.kind === "complete-record") {
    return;
  }
  if (operation.kind !== "authenticated-ranges")
    throw new TypeError("RecordCodec.planStorageRead() returned an unsupported discriminant");
  if (capabilities.fieldRead.kind !== "storage-ranges")
    throw new Error("Codec returned a range plan without advertising storage-range reads");
  if (capabilities.fieldRead.authentication !== "per-field")
    throw new Error("Codec returned an unauthenticated storage-range plan");
  const plan = operation.plan;
  if (!object(plan)) throw new TypeError("Authenticated range plan is missing");
  safeSize(plan.recordBytes, "Range plan recordBytes", false);
  if (reference && plan.recordBytes !== reference.serializedSize)
    throw new Error("Range plan recordBytes disagrees with the authenticated reference");
  if (!object(plan.range)) throw new TypeError("Range plan range is missing");
  safeSize(plan.range.offset, "Range plan directory offset");
  safeSize(plan.range.length, "Range plan directory length", false);
  if (
    !Number.isSafeInteger(plan.range.offset + plan.range.length) ||
    plan.range.offset + plan.range.length > plan.recordBytes
  )
    throw new RangeError("Range plan directory exceeds the persisted record size");
  digest(plan.expectedDigest, "Range plan expectedDigest");
  if (reference) {
    const directory = reference.representation.selectiveRead;
    if (!directory)
      throw new Error("Authenticated range plan has no authenticated directory in its reference");
    if (
      plan.range.offset !== directory.offset ||
      plan.range.length !== directory.length ||
      plan.expectedDigest !== directory.digest
    )
      throw new Error("Authenticated range plan conflicts with its persisted reference directory");
  }
  if (typeof plan.workingBytes !== "function")
    throw new TypeError("Range plan workingBytes() is required");
  safeSize(plan.workingBytes(false), "Range plan cold workingBytes");
  safeSize(plan.workingBytes(true), "Range plan cached workingBytes");
  if (typeof plan.decodeMetadata !== "function" || typeof plan.validateFieldResponse !== "function")
    throw new TypeError("Authenticated range plan must validate directory and field responses");
  if (
    !object(plan.fieldDecoder) ||
    (plan.fieldDecoder.kind !== "individual" && plan.fieldDecoder.kind !== "coalesced")
  )
    throw new TypeError("Authenticated range plan fieldDecoder has an unsupported discriminant");
  if (typeof plan.fieldDecoder.decodeField !== "function")
    throw new TypeError("Authenticated range fieldDecoder.decodeField() is required");
  if (
    plan.fieldDecoder.kind === "coalesced" &&
    typeof plan.fieldDecoder.decodeFields !== "function"
  )
    throw new TypeError("Coalesced range fieldDecoder.decodeFields() is required");
}

export function validateRecordValidationResult(
  value: unknown,
): asserts value is import("../contracts/physical-codec.js").RecordValidationResult {
  if (!object(value))
    throw new TypeError(
      "RecordCodec.validate() returned an invalid RecordValidationResult: expected an object",
    );
  if (value.kind === "structural-only") return;
  if (value.kind === "decoded-document" && object(value.document)) return;
  throw new TypeError(
    "RecordCodec.validate() returned an invalid RecordValidationResult: expected structural-only or decoded-document",
  );
}
