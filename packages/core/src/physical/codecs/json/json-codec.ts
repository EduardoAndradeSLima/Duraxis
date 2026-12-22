import type {
  DocumentRecord,
  CollectionDefinition,
} from "../../../catalog/collection-schema-model.js";
import {
  encodeOwnedDocument,
  serializeDocumentJson,
} from "../../../catalog/collection-schema-model.js";
import type { ResourceLimits } from "../../../resources/resource-manager.js";
import type {
  PhysicalCodec,
  RecordCodec,
  RecordDecodingContext,
} from "../../contracts/physical-codec.js";
import { ResourceExhaustedError } from "../../../resources/resource-manager.js";
import { sha256 } from "../../../integrity/integrity.js";
import { classicJsonPages } from "../shared/classic-pages.js";
import { utf8ReferenceCodec } from "../shared/basic-codec-components.js";
import { jsonMetadataCodec } from "./metadata-codec.js";
import {
  decodeSegmentedRecord,
  isSegmentedRecord,
  createObjectSuffix,
  parseObjectSuffix,
  planStorageRead,
  verifyObjectSuffix,
} from "../segmented/segmented-format.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function decodeJson(
  bytes: Uint8Array,
  maxDocumentBytes = Infinity,
  context?: RecordDecodingContext,
): DocumentRecord {
  const persistedLimit = context?.limits?.persistedBytes ?? Infinity;
  if (bytes.byteLength > persistedLimit)
    throw new ResourceExhaustedError("storageReadBytes", persistedLimit);
  if (Buffer.from(bytes.subarray(0, 4)).toString("ascii") === "DBO1")
    throw new Error("Stored record uses an incompatible binary codec");
  if (isSegmentedRecord(bytes)) return decodeSegmentedRecord(bytes, maxDocumentBytes);
  if (bytes.byteLength > maxDocumentBytes)
    throw new ResourceExhaustedError("documentBytes", maxDocumentBytes);
  const value: unknown = JSON.parse(decoder.decode(bytes));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid stored document");
  return value as DocumentRecord;
}

export class JSONCodec implements PhysicalCodec {
  public readonly id: string = "json-v1";
  public readonly formatIdentity: string = "cpse-json-segmented-v1";
  public readonly pages = classicJsonPages;
  public readonly metadata = jsonMetadataCodec;
  public readonly references = Object.freeze({
    ...utf8ReferenceCodec,
    objectSuffix: {
      kind: "supported" as const,
      create: createObjectSuffix,
      parse: parseObjectSuffix,
      verify: verifyObjectSuffix,
    },
  });
  public readonly records: RecordCodec = Object.freeze<RecordCodec>({
    resourceBounds(logicalBytes, persistedBytes = logicalBytes) {
      return {
        retainedBytes: persistedBytes + 1024,
        preparationWorkingBytes: persistedBytes * 3 + 1024,
        finalizationWorkingBytes: 0,
        verificationWorkingBytes: logicalBytes * 16 + persistedBytes * 8 + 4096,
        decodingWorkingBytes: persistedBytes * 4 + 1024,
      };
    },
    capabilities(representation) {
      const legacySegmented = representation?.selectiveRead?.kind === "authenticated-directory";
      return {
        encode: { kind: "schema-independent" },
        decode: { kind: "complete-record", layoutRequired: false },
        validation: { kind: "decode-once" },
        fieldDecode: { kind: "whole-record-projection" },
        fieldRead: legacySegmented
          ? { kind: "storage-ranges", authentication: "per-field" }
          : { kind: "whole-record" },
        rewrite: { kind: "unsupported" },
        sizes: { serialized: true, logical: true },
      };
    },
    encode(value, _schema, _layout, limits, encoding) {
      if (limits) return encodeOwnedDocument(value, limits, encoding);
      return encoder.encode(serializeDocumentJson(value, Number.MAX_SAFE_INTEGER));
    },
    finalize(bytes) {
      return bytes;
    },
    finalizationWorkingBytes() {
      return 0;
    },
    encodeDetailed(value, schema, layout, limits, encoding) {
      const bytes = this.encode(value, schema, layout, limits, encoding);
      return {
        bytes,
        persistedBytes: bytes,
        preparedSize: bytes.byteLength,
        serializedSize: bytes.byteLength,
        logicalSize: bytes.byteLength,
        integrity: { algorithm: "sha-256", digest: sha256(bytes) },
        representation: { kind: "self-describing", formatIdentity: "cpse-json-segmented-v1" },
      };
    },
    decode(bytes, _schema, _layout, maxDocumentBytes, _reference, context) {
      return decodeJson(bytes, maxDocumentBytes, context);
    },
    validate(bytes, context) {
      return {
        kind: "decoded-document",
        document: this.decode(
          bytes,
          context?.schema,
          context?.layout,
          context?.limits?.logicalDocumentBytes,
          context?.reference,
          context,
        ),
      };
    },
    serializedSize(value, schema, layout) {
      return this.encode(value, schema, layout).byteLength;
    },
    logicalSize(value) {
      return Buffer.byteLength(serializeDocumentJson(value, Number.MAX_SAFE_INTEGER));
    },
    planStorageRead(reference) {
      const plan = planStorageRead(reference);
      return plan ? { kind: "authenticated-ranges", plan } : { kind: "complete-record" };
    },
    verifyReference(reference, bytes) {
      const expectedSegmented =
        typeof reference === "string"
          ? Boolean(planStorageRead(reference))
          : reference.representation.selectiveRead !== undefined;
      if (expectedSegmented !== isSegmentedRecord(bytes))
        throw new Error("Document encoding does not match immutable reference");
    },
    decodeFields(bytes, fields, schema, layout, context) {
      const value = this.decode(
        bytes,
        context?.schema ?? schema,
        context?.layout ?? layout,
        context?.limits?.logicalDocumentBytes,
        context?.reference,
        context,
      );
      return new Map(
        fields.filter((field) => Object.hasOwn(value, field)).map((field) => [field, value[field]]),
      );
    },
  });
}

export type { CollectionDefinition };

export function decodeDocument(bytes: Uint8Array, maxBytes = Infinity): DocumentRecord {
  return decodeJson(bytes, maxBytes);
}
