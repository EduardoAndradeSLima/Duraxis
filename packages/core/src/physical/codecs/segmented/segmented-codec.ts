import type { DocumentRecord } from "../../../catalog/collection-schema-model.js";
import type {
  PhysicalCodec,
  RecordCodec,
  RecordDecodingContext,
} from "../../contracts/physical-codec.js";
import {
  decodeSegmentedRecord,
  encodeSegmentedRecord,
  isSegmentedRecord,
  createObjectSuffix,
  parseObjectSuffix,
  planStorageRead,
  MAX_RECORD_DIRECTORY_BYTES,
} from "./segmented-format.js";
import {
  encodeOwnedDocument,
  serializeDocumentJson,
} from "../../../catalog/collection-schema-model.js";
import { JSONCodec } from "../json/json-codec.js";
import { assertDigest, sha256 } from "../../../integrity/integrity.js";
import { ResourceExhaustedError } from "../../../resources/resource-manager.js";

const decoder = new TextDecoder("utf-8", { fatal: true });

function decodeJson(bytes: Uint8Array): DocumentRecord {
  const value: unknown = JSON.parse(decoder.decode(bytes));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid stored document");
  return value as DocumentRecord;
}

export class SegmentedCodec implements PhysicalCodec {
  public readonly id: string = "segmented-v1";
  public readonly formatIdentity: string = "cpse-json-segmented-v1";
  private readonly json = new JSONCodec();
  public readonly pages = this.json.pages;
  public readonly metadata = this.json.metadata;
  public readonly references = this.json.references;
  public readonly records: RecordCodec = Object.freeze<RecordCodec>({
    resourceBounds(logicalBytes, persistedBytes = logicalBytes) {
      return {
        retainedBytes: logicalBytes * 12 + MAX_RECORD_DIRECTORY_BYTES + 4096,
        preparationWorkingBytes: logicalBytes * 5 + 4096,
        finalizationWorkingBytes: logicalBytes * 16 + MAX_RECORD_DIRECTORY_BYTES * 4,
        verificationWorkingBytes: persistedBytes * 8 + MAX_RECORD_DIRECTORY_BYTES * 4,
        decodingWorkingBytes: persistedBytes * 12 + MAX_RECORD_DIRECTORY_BYTES * 4,
      };
    },
    capabilities(representation) {
      const ranges = representation?.selectiveRead;
      return {
        encode: { kind: "schema-independent" },
        decode: { kind: "complete-record", layoutRequired: false },
        validation: { kind: "decode-once" },
        fieldDecode: { kind: "whole-record-projection" },
        fieldRead: ranges
          ? { kind: "storage-ranges", authentication: "per-field" }
          : { kind: "whole-record" },
        rewrite: { kind: "reencode" },
        sizes: { serialized: true, logical: true },
      };
    },
    encode(value, _schema, _layout, limits, encoding) {
      return limits
        ? encodeOwnedDocument(value, limits, encoding)
        : new TextEncoder().encode(serializeDocumentJson(value, Number.MAX_SAFE_INTEGER));
    },
    finalize(bytes) {
      return encodeSegmentedRecord(bytes);
    },
    encodeDetailed(value, schema, layout, limits, encoding) {
      const prepared = this.encode(value, schema, layout, limits, encoding),
        bytes = this.finalize(prepared),
        suffix = createObjectSuffix(bytes),
        directory = suffix ? parseObjectSuffix(suffix) : undefined;
      return {
        bytes: prepared,
        persistedBytes: bytes,
        preparedSize: prepared.byteLength,
        serializedSize: bytes.byteLength,
        logicalSize: prepared.byteLength,
        integrity: { algorithm: "sha-256", digest: sha256(bytes) },
        representation: {
          kind: "self-describing",
          formatIdentity: "cpse-json-segmented-v1",
          ...(directory
            ? {
                selectiveRead: {
                  kind: "authenticated-directory" as const,
                  offset: 0,
                  length: directory.metadataSize,
                  digest: directory.metadataDigest,
                },
              }
            : {}),
        },
      };
    },
    decode(bytes, _schema, _layout, maxDocumentBytes, _reference, context?: RecordDecodingContext) {
      const persistedLimit = context?.limits?.persistedBytes ?? Infinity;
      if (bytes.byteLength > persistedLimit)
        throw new ResourceExhaustedError("storageReadBytes", persistedLimit);
      if (isSegmentedRecord(bytes)) return decodeSegmentedRecord(bytes, maxDocumentBytes);
      if (bytes.byteLength > (maxDocumentBytes ?? Infinity))
        throw new ResourceExhaustedError("documentBytes", maxDocumentBytes!);
      return decodeJson(bytes);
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
    finalizationWorkingBytes(bytes) {
      return bytes.byteLength * 8 + MAX_RECORD_DIRECTORY_BYTES * 4;
    },
    serializedSize(value) {
      return this.encodeDetailed(value).serializedSize;
    },
    logicalSize(value) {
      return Buffer.byteLength(serializeDocumentJson(value, Number.MAX_SAFE_INTEGER));
    },
    planStorageRead(reference) {
      const plan = planStorageRead(reference);
      return plan ? { kind: "authenticated-ranges", plan } : { kind: "complete-record" };
    },
    verifyReference(reference, bytes) {
      const selective =
        typeof reference === "string"
          ? Boolean(planStorageRead(reference))
          : reference.representation.selectiveRead !== undefined;
      if (selective !== isSegmentedRecord(bytes))
        throw new Error("Document encoding does not match immutable reference");
    },
    decodeFields(bytes, fields, schema, layout, context) {
      const document = this.decode(
        bytes,
        context?.schema ?? schema,
        context?.layout ?? layout,
        context?.limits?.logicalDocumentBytes,
        context?.reference,
        context,
      );
      return new Map(
        fields
          .filter((field) => Object.hasOwn(document, field))
          .map((field) => [field, document[field]]),
      );
    },
  });
}
