import type {
  DocumentRecord,
  CollectionDefinition,
} from "../../../catalog/collection-schema-model.js";
import type {
  PhysicalCodec,
  RecordCodec,
  RecordDecodingContext,
  RecordReadRepresentation,
  RecordEncodingRepresentation,
  MetadataContext,
  OutcomeMetadata,
  MetadataFamilyCodec,
  PersistedIndexPolicy,
} from "../../contracts/physical-codec.js";
import type {
  CommitRecord,
  AtomicControlHead,
  IdempotencyLedger,
  Manifest,
  OwnershipLock,
  OwnershipLease,
  PhysicalMigrationProgress,
} from "../../../commit/metadata-models.js";
import { TRANSACTION_ID } from "../../../commit/metadata-validation.js";
import { validateOwnership } from "../../../concurrency/ownership-validation.js";
import type { EntityLayout } from "./layout-format.js";
import {
  compileLayout,
  decodeLayout,
  encodeLayout,
  layoutIdentity,
  LayoutSnapshot,
} from "./layout-format.js";
import {
  binaryRecordProjection,
  decodeBinaryRecord,
  encodeBinaryRecord,
  type BinaryRecordReference,
} from "./record-format.js";
import { digest, frame, unframe, MAX_BINARY_BYTES } from "./binary-format.js";
import { adaptivePages } from "./page-format.js";
import { binaryReferenceFormat } from "./reference-format.js";
import { decodeValue, encodeValue, logicalValueBytes } from "./value-format.js";
import {
  ResourceExhaustedError,
  type ResourceLimits,
} from "../../../resources/resource-manager.js";
import { randomUUID } from "node:crypto";
import type { StatisticsMetadata } from "../../../query/statistics/statistics.types.js";
import {
  compactStatistics,
  compactStatisticsEntries,
  validatePhysicalStatistics,
} from "../shared/statistics.js";
import { decodeManifestSemantic } from "../shared/manifest.js";

function asLayout(layout: unknown, schema?: CollectionDefinition): EntityLayout {
  if (layout && typeof layout === "object" && "entity" in layout) return layout as EntityLayout;
  if (!schema) throw new TypeError("Binary record codec requires a compiled layout or schema");
  return compileLayout(schema);
}

function referenceFrom(bytes: Uint8Array, layout: EntityLayout): BinaryRecordReference {
  if (bytes.byteLength < 52 || new TextDecoder().decode(bytes.subarray(0, 4)) !== "DBF1")
    throw new Error("Invalid binary record header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const identity = Buffer.from(bytes.subarray(16, 48)).toString("hex");
  if (identity !== layoutIdentity(layout))
    throw new Error("Binary record layout identity mismatch");
  const metadataBytes = view.getUint32(12, true),
    recordBytes = view.getUint32(8, true);
  if (recordBytes !== bytes.byteLength || metadataBytes < 52 || metadataBytes > recordBytes)
    throw new Error("Invalid binary record lengths");
  return {
    layout: identity,
    recordBytes,
    metadataBytes,
    ...(layout.groupFields
      ? { metadataDigest: Buffer.from(digest(bytes.subarray(0, metadataBytes))).toString("hex") }
      : {}),
    recordDigest: Buffer.from(digest(bytes)).toString("hex"),
  };
}

function binaryReferenceSuffix(
  bytes: Uint8Array,
  representation?: RecordEncodingRepresentation,
): string | undefined {
  if (representation?.kind !== "layout-bound") return undefined;
  if (bytes.byteLength < 52 || new TextDecoder().decode(bytes.subarray(0, 4)) !== "DBF1")
    throw new Error("Binary layout reference does not name a DBF1 record");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    identity = Buffer.from(bytes.subarray(16, 48)).toString("hex"),
    metadataBytes = view.getUint32(12, true),
    recordBytes = view.getUint32(8, true);
  if (
    identity !== representation.layoutIdentity ||
    recordBytes !== bytes.byteLength ||
    metadataBytes !== representation.metadataBytes
  )
    throw new Error("Binary record contradicts its immutable layout reference");
  const metadataDigest = representation.metadataDigest ?? "-";
  if (
    metadataDigest !== "-" &&
    Buffer.from(digest(bytes.subarray(0, metadataBytes))).toString("hex") !== metadataDigest
  )
    throw new Error("Binary record metadata integrity check failed");
  return `binary~${identity}~${recordBytes}~${metadataBytes}~${metadataDigest}`;
}

function parseBinaryReferenceSuffix(suffix: string) {
  const match = /^binary~([a-f0-9]{64})~([1-9][0-9]{0,9})~([1-9][0-9]{0,9})~(-|[a-f0-9]{64})$/.exec(
    suffix,
  );
  if (!match) throw new Error("Invalid binary record reference metadata");
  const serializedSize = Number(match[2]),
    metadataSize = Number(match[3]),
    metadataDigest = match[4] === "-" ? undefined : match[4];
  if (
    !Number.isSafeInteger(serializedSize) ||
    !Number.isSafeInteger(metadataSize) ||
    metadataSize < 52 ||
    metadataSize > serializedSize ||
    serializedSize > MAX_BINARY_BYTES
  )
    throw new Error("Invalid binary record reference bounds");
  return {
    serializedSize,
    metadataSize,
    ...(metadataDigest ? { metadataDigest } : {}),
    ...(metadataDigest ? { range: { offset: 0, length: metadataSize } } : {}),
    representation: {
      kind: "layout-bound" as const,
      layoutIdentity: match[1]!,
      metadataBytes: metadataSize,
      ...(metadataDigest
        ? {
            metadataDigest,
            selectiveRead: {
              kind: "authenticated-directory" as const,
              offset: 0,
              length: metadataSize,
              digest: metadataDigest,
            },
          }
        : {}),
    },
  };
}

function verifyBinaryReferenceSuffix(suffix: string | undefined, bytes: Uint8Array): void {
  if (suffix === undefined) return;
  const reference = parseBinaryReferenceSuffix(suffix);
  if (
    bytes.byteLength !== reference.serializedSize ||
    bytes.byteLength < 52 ||
    new TextDecoder().decode(bytes.subarray(0, 4)) !== "DBF1"
  )
    throw new Error("Binary record reference size mismatch");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    Buffer.from(bytes.subarray(16, 48)).toString("hex") !==
      reference.representation.layoutIdentity ||
    view.getUint32(8, true) !== reference.serializedSize ||
    view.getUint32(12, true) !== reference.metadataSize
  )
    throw new Error("Binary record reference binding mismatch");
  if (
    reference.metadataDigest &&
    Buffer.from(digest(bytes.subarray(0, reference.metadataSize))).toString("hex") !==
      reference.metadataDigest
  )
    throw new Error("Binary record metadata integrity check failed");
}

export class BinaryCodec implements PhysicalCodec {
  public readonly id: string = "binary-v1";
  public readonly formatIdentity: string = "binary-v1";
  public readonly pages = adaptivePages;
  public readonly metadata = Object.freeze({
    maxBytes: MAX_BINARY_BYTES,
    outcomes: Object.freeze({
      encode(value: OutcomeMetadata, context: MetadataContext) {
        if (!value.id || (value.status !== "committed" && value.status !== "not_committed"))
          throw new Error("Invalid transaction outcome metadata");
        const payload =
          context.scope === "namespace"
            ? [context.namespace, [value.id, value.status === "committed" ? 1 : 0]]
            : [value.id, value.status];
        return frame("DBO1", encodeValue(metadataValue(payload)));
      },
      decode(bytes: Uint8Array, expectedIdentity: string, context: MetadataContext) {
        const payload = decodeValue(unframe("DBO1", bytes));
        const tuple =
          context.scope === "namespace"
            ? Array.isArray(payload) && payload[0] === context.namespace
              ? payload[1]
              : undefined
            : payload;
        const expectedStatus = (status: unknown): boolean =>
          context.scope === "namespace"
            ? status === 1 || status === 0
            : status === "committed" || status === "not_committed";
        if (
          !Array.isArray(tuple) ||
          tuple.length !== 2 ||
          tuple[0] !== expectedIdentity ||
          !expectedStatus(tuple[1])
        )
          throw new Error("Transaction outcome identity mismatch");
        return {
          id: expectedIdentity,
          status:
            context.scope === "namespace"
              ? tuple[1] === 1
                ? "committed"
                : "not_committed"
              : tuple[1],
        };
      },
    }),
    commits: Object.freeze<MetadataFamilyCodec<CommitRecord>>({
      encode(value, context) {
        const payload =
          context.scope === "namespace"
            ? [context.namespace, [value.transactionId, value.previous]]
            : value;
        return frame("DBC1", encodeValue(metadataValue(payload)));
      },
      decode(bytes, context) {
        const payload = decodeValue(unframe("DBC1", bytes));
        if (context.scope === "global") {
          if (
            !payload ||
            typeof payload !== "object" ||
            (payload as CommitRecord).format !== 1 ||
            typeof (payload as CommitRecord).transactionId !== "string" ||
            ((payload as CommitRecord).previous !== null &&
              typeof (payload as CommitRecord).previous !== "string")
          )
            throw new Error("Invalid commit metadata");
          return payload as CommitRecord;
        }
        const tuple =
          Array.isArray(payload) && payload[0] === context.namespace ? payload[1] : undefined;
        if (
          !Array.isArray(tuple) ||
          tuple.length !== 2 ||
          typeof tuple[0] !== "string" ||
          (tuple[1] !== null && typeof tuple[1] !== "string")
        )
          throw new Error("Invalid namespaced commit metadata");
        return { format: 1, transactionId: tuple[0], previous: tuple[1] };
      },
    }),
    sequences: Object.freeze<MetadataFamilyCodec<Readonly<Record<string, number>>>>({
      encode(value, context) {
        validateSequenceMetadata(value);
        const payload = context.scope === "namespace" ? [context.namespace, value] : value;
        return frame("DBQ1", encodeValue(metadataValue(payload)));
      },
      decode(bytes, context) {
        let value = decodeValue(unframe("DBQ1", bytes));
        if (context.scope === "namespace") {
          if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
            throw new Error("Foreign namespaced sequences metadata");
          value = value[1];
        }
        validateSequenceMetadata(value);
        return value;
      },
    }),
    idempotency: Object.freeze<MetadataFamilyCodec<IdempotencyLedger>>({
      encode(value, context) {
        validateIdempotencyMetadata(value);
        const payload = context.scope === "namespace" ? [context.namespace, value] : value;
        return frame("DBI1", encodeValue(metadataValue(payload)));
      },
      decode(bytes, context) {
        let value = decodeValue(unframe("DBI1", bytes));
        if (context.scope === "namespace") {
          if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
            throw new Error("Foreign namespaced idempotency metadata");
          value = value[1];
        }
        validateIdempotencyMetadata(value);
        return value;
      },
    }),
    locks: Object.freeze<MetadataFamilyCodec<OwnershipLock>>({
      encode(value, context) {
        validateLockMetadata(value);
        const payload = context.scope === "namespace" ? [context.namespace, value] : value;
        return frame("DBL1", encodeValue(metadataValue(payload)));
      },
      decode(bytes, context) {
        let value = decodeValue(unframe("DBL1", bytes));
        if (context.scope === "namespace") {
          if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
            throw new Error("Foreign namespaced lock metadata");
          value = value[1];
        }
        validateLockMetadata(value);
        return { ownerId: value.ownerId, fencingToken: value.fencingToken };
      },
    }),
    leases: Object.freeze<MetadataFamilyCodec<OwnershipLease>>({
      encode(value, context) {
        validateOwnership(value, true);
        const payload = context.scope === "namespace" ? [context.namespace, value] : value;
        return frame("DBE1", encodeValue(metadataValue(payload)));
      },
      decode(bytes, context) {
        let value = decodeValue(unframe("DBE1", bytes));
        if (context.scope === "namespace") {
          if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
            throw new Error("Foreign namespaced lease metadata");
          value = value[1];
        }
        validateOwnership(value, true);
        return value;
      },
    }),
    migrations: Object.freeze<MetadataFamilyCodec<PhysicalMigrationProgress>>({
      encode(value, context) {
        validateMigrationMetadata(value);
        const payload = context.scope === "namespace" ? [context.namespace, value] : value;
        return frame("DBX1", encodeValue(metadataValue(payload)));
      },
      decode(bytes, context) {
        let value = decodeValue(unframe("DBX1", bytes));
        if (context.scope === "namespace") {
          if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
            throw new Error("Foreign namespaced physical migration progress");
          value = value[1];
        }
        validateMigrationMetadata(value);
        return value;
      },
    }),
    indexPolicies: Object.freeze<MetadataFamilyCodec<PersistedIndexPolicy>>({
      encode(value, context) {
        validateIndexPolicyMetadata(value);
        const policy = [value.maxKeys, value.maxNodeBytes],
          payload = context.scope === "namespace" ? [context.namespace, policy] : policy;
        return frame("DBT1", encodeValue(metadataValue(payload)));
      },
      decode(bytes, context) {
        let value = decodeValue(unframe("DBT1", bytes));
        if (context.scope === "namespace") {
          if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
            throw new Error("Foreign namespaced index policy metadata");
          value = value[1];
        }
        if (!Array.isArray(value) || value.length !== 2)
          throw new Error("Invalid index policy metadata");
        const policy = { maxKeys: value[0], maxNodeBytes: value[1] };
        validateIndexPolicyMetadata(policy);
        return policy;
      },
    }),
    statistics: Object.freeze<MetadataFamilyCodec<StatisticsMetadata>>({
      encode(value, context) {
        if (!Array.isArray(value.entries) || value.entries.length > 1024)
          throw new Error("Invalid statistics metadata");
        if (value.physical !== null) validatePhysicalStatistics(value.physical);
        if (context.scope === "global" && value.physical !== null)
          throw new Error("Global statistics cannot contain physical state");
        const contents =
            context.scope === "global"
              ? compactStatistics(value.entries)
              : [
                  context.namespace,
                  { entries: compactStatistics(value.entries), physical: value.physical },
                ],
          payload = metadataValue(contents);
        return frame("DBS1", encodeValue(payload));
      },
      decode(bytes, context) {
        let value = decodeValue(unframe("DBS1", bytes));
        if (context.scope === "global")
          return { entries: compactStatisticsEntries(value), physical: null };
        if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
          throw new Error("Foreign namespaced statistics metadata");
        const payload = value[1];
        if (
          !payload ||
          typeof payload !== "object" ||
          Array.isArray(payload) ||
          !Array.isArray((payload as { entries?: unknown }).entries) ||
          (payload as { entries: unknown[] }).entries.length > 1024 ||
          !Object.hasOwn(payload, "physical")
        )
          throw new Error("Invalid namespaced statistics metadata");
        const entries = compactStatisticsEntries((payload as { entries: unknown[] }).entries),
          physical = (payload as { physical: unknown }).physical;
        if (physical !== null) validatePhysicalStatistics(physical);
        return { entries, physical };
      },
    }),
    manifests: Object.freeze<MetadataFamilyCodec<Manifest>>({
      encode(value, context) {
        if (context.scope !== "global")
          throw new Error("Manifests are persisted in the global scope");
        return encodeBinaryManifest(value);
      },
      decode(bytes, context) {
        if (context.scope !== "global")
          throw new Error("Manifests are persisted in the global scope");
        return decodeManifestSemantic(decodeBinaryManifest(bytes));
      },
    }),
    controlHeads: Object.freeze<MetadataFamilyCodec<AtomicControlHead>>({
      encode(value, context) {
        validateControlHeadMetadata(value);
        const payload = context.scope === "namespace" ? [context.namespace, value] : value;
        return frame("DBH1", encodeValue(metadataValue(payload)));
      },
      decode(bytes, context) {
        let value = decodeValue(unframe("DBH1", bytes));
        if (context.scope === "namespace") {
          if (!Array.isArray(value) || value.length !== 2 || value[0] !== context.namespace)
            throw new Error("Foreign namespaced control head metadata");
          value = value[1];
        }
        validateControlHeadMetadata(value);
        return value;
      },
    }),
  });
  public readonly references = Object.freeze({
    encode(value: string, context?: { readonly prefix?: string }) {
      if (!context?.prefix) return new TextEncoder().encode(value);
      if (!value.startsWith(context.prefix)) throw new Error("Foreign binary physical reference");
      const token = value.slice(context.prefix.length),
        bytes = Buffer.from(token, "base64url");
      if (!token || bytes.toString("base64url") !== token)
        throw new Error("Invalid binary physical reference");
      return Uint8Array.from(bytes);
    },
    decode(bytes: Uint8Array, context?: { readonly prefix?: string }) {
      if (!context?.prefix) return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return context.prefix + Buffer.from(bytes).toString("base64url");
    },
    validate(value: string) {
      if (!value || value.includes("\0")) throw new Error("Invalid physical reference");
    },
    objectSuffix: {
      kind: "supported" as const,
      create: binaryReferenceSuffix,
      parse: parseBinaryReferenceSuffix,
      verify: verifyBinaryReferenceSuffix,
    },
    ...binaryReferenceFormat,
  });
  public readonly layouts = Object.freeze({
    compile: compileLayout,
    encode: (layout: unknown) => encodeLayout(layout as EntityLayout),
    decode: decodeLayout,
    identity: (layout: unknown) => layoutIdentity(layout as EntityLayout),
    describe(layout: unknown) {
      const compiled = layout as EntityLayout;
      return { entity: compiled.entity, recordPolicy: compiled.recordPolicy };
    },
    isCompatible(layout: unknown, schema: CollectionDefinition) {
      const compiled = layout as EntityLayout;
      return (
        compiled.entity === schema.name &&
        compiled.allowAdditionalFields === schema.allowAdditionalFields &&
        Object.entries(schema.fields ?? {}).length === compiled.fields.length &&
        Object.entries(schema.fields ?? {}).every(([name, rule]) =>
          compiled.fields.some(
            (field) =>
              field.name === name &&
              field.type === rule.type &&
              field.nullable === (rule.nullable === true),
          ),
        )
      );
    },
  });
  public readonly records: RecordCodec = Object.freeze<RecordCodec>({
    resourceBounds(logicalBytes, persistedBytes = logicalBytes) {
      const framing = 1024 * 1024;
      return {
        retainedBytes: logicalBytes * 16 + framing,
        preparationWorkingBytes: logicalBytes * 16 + framing,
        finalizationWorkingBytes: 0,
        verificationWorkingBytes: persistedBytes * 4 + framing,
        decodingWorkingBytes: persistedBytes * 16 + framing,
      };
    },
    capabilities(representation, layout) {
      const compiled = layout as EntityLayout | undefined,
        supportsRanges =
          representation?.kind === "layout-bound" &&
          typeof representation.metadataDigest === "string" &&
          (compiled?.recordPolicy === "grouped" || compiled?.recordPolicy === "selective");
      return {
        encode: { kind: "schema-dependent", layoutRequired: true },
        validation: { kind: "decode-once" },
        decode: {
          kind: "complete-record",
          layoutRequired: representation?.kind !== "self-describing",
        },
        fieldDecode: { kind: "whole-record-projection" },
        fieldRead: supportsRanges
          ? { kind: "storage-ranges", authentication: "per-field" }
          : { kind: "whole-record" },
        rewrite: { kind: "unsupported" },
        sizes: { serialized: true, logical: true },
      };
    },
    encode(value, schema, layout, limits?: Readonly<ResourceLimits>) {
      const logicalBytes = logicalValueBytes(value);
      if (limits && logicalBytes > limits.maxDocumentBytes)
        throw new ResourceExhaustedError("documentBytes", limits.maxDocumentBytes);
      if (!layout) throw new TypeError("New BinaryCodec records require a compiled DBF1 layout");
      return encodeBinaryRecord(asLayout(layout, schema), value).bytes;
    },
    finalize(bytes) {
      return bytes;
    },
    finalizationWorkingBytes() {
      return 0;
    },
    encodeDetailed(value, schema, layout, limits, encoding) {
      if (layout) {
        const encoded = encodeBinaryRecord(asLayout(layout, schema), value);
        if (limits && logicalValueBytes(value) > limits.maxDocumentBytes)
          throw new ResourceExhaustedError("documentBytes", limits.maxDocumentBytes);
        return {
          bytes: encoded.bytes,
          persistedBytes: encoded.bytes,
          preparedSize: encoded.bytes.byteLength,
          serializedSize: encoded.reference.recordBytes,
          logicalSize: logicalValueBytes(value),
          integrity: { algorithm: "sha-256", digest: encoded.reference.recordDigest },
          representation: {
            kind: "layout-bound",
            layoutIdentity: encoded.reference.layout,
            metadataBytes: encoded.reference.metadataBytes,
            ...(encoded.reference.metadataDigest === undefined
              ? {}
              : { metadataDigest: encoded.reference.metadataDigest }),
            ...(encoded.reference.metadataDigest === undefined
              ? {}
              : {
                  selectiveRead: {
                    kind: "authenticated-directory" as const,
                    offset: 0,
                    length: encoded.reference.metadataBytes,
                    digest: encoded.reference.metadataDigest,
                  },
                }),
          },
        };
      }
      if (!layout) throw new TypeError("New BinaryCodec records require a compiled DBF1 layout");
      const encoded = encodeBinaryRecord(asLayout(layout, schema), value);
      if (limits && logicalValueBytes(value) > limits.maxDocumentBytes)
        throw new ResourceExhaustedError("documentBytes", limits.maxDocumentBytes);
      return {
        bytes: encoded.bytes,
        persistedBytes: encoded.bytes,
        preparedSize: encoded.bytes.byteLength,
        serializedSize: encoded.reference.recordBytes,
        logicalSize: logicalValueBytes(value),
        integrity: { algorithm: "sha-256", digest: encoded.reference.recordDigest },
        representation: {
          kind: "layout-bound",
          layoutIdentity: encoded.reference.layout,
          metadataBytes: encoded.reference.metadataBytes,
          ...(encoded.reference.metadataDigest === undefined
            ? {}
            : { metadataDigest: encoded.reference.metadataDigest }),
          ...(encoded.reference.metadataDigest === undefined
            ? {}
            : {
                selectiveRead: {
                  kind: "authenticated-directory" as const,
                  offset: 0,
                  length: encoded.reference.metadataBytes,
                  digest: encoded.reference.metadataDigest,
                },
              }),
        },
      };
    },
    decode(bytes, schema, layout, maxDocumentBytes, reference, context?: RecordDecodingContext) {
      const persistedLimit = context?.limits?.persistedBytes ?? Infinity;
      if (bytes.byteLength > persistedLimit)
        throw new ResourceExhaustedError("storageReadBytes", persistedLimit);
      if (Buffer.from(bytes.subarray(0, 4)).toString("ascii") === "DBO1")
        throw new Error("Legacy experimental DBO1 documents are unsupported by BinaryCodec");
      const compiled = asLayout(layout, schema);
      const value = decodeBinaryRecord(
        bytes,
        reference?.representation.kind === "layout-bound"
          ? {
              layout: reference.representation.layoutIdentity,
              recordBytes: reference.serializedSize,
              metadataBytes: reference.representation.metadataBytes,
              ...(reference.representation.metadataDigest === undefined
                ? {}
                : { metadataDigest: reference.representation.metadataDigest }),
              recordDigest: reference.integrity.digest,
            }
          : referenceFrom(bytes, compiled),
        new LayoutSnapshot([compiled]),
      );
      if (logicalValueBytes(value) > (maxDocumentBytes ?? Infinity))
        throw new ResourceExhaustedError("documentBytes", maxDocumentBytes!);
      return value;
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
      return logicalValueBytes(value);
    },
    planStorageRead(reference: string | RecordReadRepresentation, layout) {
      if (typeof reference === "string" || reference.representation.kind !== "layout-bound")
        return { kind: "complete-record" };
      const metadataDigest =
        reference.representation.selectiveRead?.digest ?? reference.representation.metadataDigest;
      if (!metadataDigest) return { kind: "complete-record" };
      if (!layout) throw new TypeError("Binary projection requires a compiled layout");
      const compiled = asLayout(layout),
        descriptor: BinaryRecordReference = {
          layout: reference.representation.layoutIdentity,
          recordBytes: reference.serializedSize,
          metadataBytes: reference.representation.metadataBytes,
          metadataDigest,
          recordDigest: reference.integrity.digest,
        };
      const plan = binaryRecordProjection(descriptor, new LayoutSnapshot([compiled]));
      return plan ? { kind: "authenticated-ranges", plan } : { kind: "complete-record" };
    },
    verifyReference(reference, bytes) {
      const magic = new TextDecoder().decode(bytes.subarray(0, 4));
      if (magic === "DBO1")
        throw new Error("Legacy experimental DBO1 documents are unsupported by BinaryCodec");
      if (magic !== "DBF1") throw new Error("Binary document representation mismatch");
      if (
        bytes.byteLength < 52 ||
        new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true) !==
          bytes.byteLength
      )
        throw new Error("Invalid binary record reference binding");
      if (typeof reference !== "string" && reference.representation.kind === "layout-bound") {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          layoutIdentity = Buffer.from(bytes.subarray(16, 48)).toString("hex"),
          metadataBytes = view.getUint32(12, true);
        if (
          reference.serializedSize !== bytes.byteLength ||
          layoutIdentity !== reference.representation.layoutIdentity ||
          metadataBytes !== reference.representation.metadataBytes ||
          Buffer.from(digest(bytes)).toString("hex") !== reference.integrity.digest ||
          (reference.representation.metadataDigest !== undefined &&
            Buffer.from(digest(bytes.subarray(0, metadataBytes))).toString("hex") !==
              reference.representation.metadataDigest)
        )
          throw new Error("Binary record contradicts its authenticated reference");
      }
    },
    decodeFields(bytes, fields, schema, layout, context) {
      const decoded = this.decode(
        bytes,
        context?.schema ?? schema,
        context?.layout ?? layout,
        context?.limits?.logicalDocumentBytes,
        context?.reference,
        context,
      );
      return new Map(
        fields
          .filter((field) => Object.hasOwn(decoded, field))
          .map((field) => [field, decoded[field]]),
      );
    },
  });
}

function encodeBinaryManifest(manifest: Manifest): Uint8Array {
  const persisted = {
    identity: "duraxis.stable.manifest",
    format: manifest.format,
    transactionId: manifest.transactionId,
    commitHead: manifest.commitHead,
    primaryRoot: manifest.primaryRoot,
    indexRoots: Object.fromEntries([...manifest.indexRoots].sort(([a], [b]) => a.localeCompare(b))),
    catalog: Object.fromEntries([...manifest.catalog].sort(([a], [b]) => a.localeCompare(b))),
    ...(manifest.physicalCodecIdentity ? { codecIdentity: manifest.physicalCodecIdentity } : {}),
    ...(manifest.physicalLayouts?.size
      ? { physicalLayouts: Object.fromEntries(manifest.physicalLayouts) }
      : {}),
    ...(manifest.physicalLineages?.size
      ? { physicalLineages: Object.fromEntries(manifest.physicalLineages) }
      : {}),
    ...(manifest.physicalMaintenance?.size
      ? { physicalMaintenance: Object.fromEntries(manifest.physicalMaintenance) }
      : {}),
  };
  const head = {
    identity: "duraxis.stable.control",
    format: 1,
    controlRevision: randomUUID(),
    dataGeneration: manifest.transactionId || "initial",
    manifest: persisted,
    lockRoot: null,
    leaseRoot: null,
    fencingSequence: "0",
    outcomeRoot: null,
  };
  return frame("DBH1", encodeValue(metadataValue(head)));
}

function decodeBinaryManifest(bytes: Uint8Array): unknown {
  const value = decodeValue(unframe("DBH1", bytes));
  if (!value || typeof value !== "object" || !Object.hasOwn(value, "manifest"))
    throw new Error("Invalid binary manifest metadata");
  return (value as { manifest: unknown }).manifest;
}

function metadataValue(value: unknown): unknown {
  if (value instanceof Map)
    return Object.fromEntries([...value].map(([key, entry]) => [key, metadataValue(entry)]));
  if (Array.isArray(value)) return value.map(metadataValue);
  if (!value || typeof value !== "object" || ArrayBuffer.isView(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .map(([key, entry]) => [key, metadataValue(entry)]),
  );
}

function validateSequenceMetadata(
  value: unknown,
): asserts value is Readonly<Record<string, number>> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.values(value).some(
      (counter) => typeof counter !== "number" || !Number.isSafeInteger(counter) || counter < 0,
    )
  )
    throw new Error("Invalid sequences metadata");
}

function validateIdempotencyMetadata(value: unknown): asserts value is IdempotencyLedger {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid idempotency metadata");
  for (const entry of Object.values(value)) {
    if (
      !entry ||
      typeof entry !== "object" ||
      !TRANSACTION_ID.test(entry.id) ||
      !Number.isSafeInteger(entry.expires) ||
      entry.expires < 0
    )
      throw new Error("Invalid idempotency metadata");
  }
}

function validateLockMetadata(value: unknown): asserts value is OwnershipLock {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof (value as OwnershipLock).ownerId !== "string" ||
    !TRANSACTION_ID.test((value as OwnershipLock).ownerId) ||
    typeof (value as OwnershipLock).fencingToken !== "string" ||
    !/^[1-9][0-9]*$/.test((value as OwnershipLock).fencingToken)
  )
    throw new Error("Invalid lock metadata");
}

function validateMigrationMetadata(value: unknown): asserts value is PhysicalMigrationProgress {
  const phases = new Set([
    "copy",
    "raw",
    "administration",
    "verify-source",
    "verify-target",
    "ready",
    "cutover",
  ]);
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof (value as PhysicalMigrationProgress).source !== "string" ||
    typeof (value as PhysicalMigrationProgress).sourceGeneration !== "string" ||
    typeof (value as PhysicalMigrationProgress).schemas !== "string" ||
    typeof (value as PhysicalMigrationProgress).targetEngine !== "string" ||
    !phases.has((value as PhysicalMigrationProgress).phase) ||
    !Number.isSafeInteger((value as PhysicalMigrationProgress).position) ||
    (value as PhysicalMigrationProgress).position < 0 ||
    ((value as PhysicalMigrationProgress).cursor !== null &&
      typeof (value as PhysicalMigrationProgress).cursor !== "string") ||
    !Number.isSafeInteger((value as PhysicalMigrationProgress).records) ||
    (value as PhysicalMigrationProgress).records < 0 ||
    typeof (value as PhysicalMigrationProgress).destinationGeneration !== "string"
  )
    throw new Error("Invalid physical migration progress");
}

function validateIndexPolicyMetadata(
  value: Pick<
    import("../../contracts/physical-codec.js").IndexPagePolicy,
    "maxKeys" | "maxNodeBytes"
  >,
): void {
  if (
    !Number.isSafeInteger(value.maxKeys) ||
    value.maxKeys < 3 ||
    value.maxKeys > 4096 ||
    !Number.isSafeInteger(value.maxNodeBytes) ||
    value.maxNodeBytes < 256 ||
    value.maxNodeBytes > 1024 * 1024
  )
    throw new Error("Invalid index policy metadata");
}

function validateControlHeadMetadata(value: unknown): asserts value is AtomicControlHead {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (value as AtomicControlHead).format !== 1 ||
    typeof (value as AtomicControlHead).controlRevision !== "string" ||
    typeof (value as AtomicControlHead).dataGeneration !== "string" ||
    !(
      (value as AtomicControlHead).manifest &&
      typeof (value as AtomicControlHead).manifest === "object"
    ) ||
    ((value as AtomicControlHead).lockRoot !== null &&
      typeof (value as AtomicControlHead).lockRoot !== "string") ||
    ((value as AtomicControlHead).leaseRoot !== null &&
      typeof (value as AtomicControlHead).leaseRoot !== "string") ||
    typeof (value as AtomicControlHead).fencingSequence !== "string" ||
    ((value as AtomicControlHead).outcomeRoot !== null &&
      typeof (value as AtomicControlHead).outcomeRoot !== "string")
  )
    throw new Error("Invalid control head metadata");
}
