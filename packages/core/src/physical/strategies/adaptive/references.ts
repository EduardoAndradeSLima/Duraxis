import { randomUUID } from "node:crypto";
import { storageNamespace } from "../../../security/storage-namespace.js";
import type { PhysicalReferenceStrategy } from "../../contracts/physical-reference-strategy.js";
import type { IndexPagePolicy } from "../../contracts/index-storage-strategy.js";
import type {
  LayoutCodec,
  ObjectReferenceDescriptor,
  RecordReadRepresentation,
  RecordEncodingRepresentation,
  ReferenceCodec,
} from "../../contracts/physical-codec.js";
import { sha256 } from "../../../integrity/integrity.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  DIGEST = /^[0-9a-f]{64}$/;

function uuidBytes(id: string): Uint8Array {
  if (!UUID.test(id)) throw new Error("Invalid physical transaction ID");
  return Buffer.from(id.replaceAll("-", ""), "hex");
}

function assertUuid(bytes: Uint8Array): void {
  const hex = Buffer.from(bytes).toString("hex"),
    id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  if (bytes.byteLength !== 16 || !UUID.test(id)) throw new Error("Invalid physical identity");
}

function decodeToken(key: string, prefix: string): Uint8Array {
  if (!key.startsWith(prefix)) throw new Error("Foreign physical reference");
  const value = key.slice(prefix.length);
  if (!value || value.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(value))
    throw new Error("Invalid physical reference");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw new Error("Noncanonical physical reference");
  return bytes;
}

type AdaptiveReferences = PhysicalReferenceStrategy & {
  objectKey(bytes: Uint8Array, representation?: RecordReadRepresentation | boolean): string;
  recordRepresentation(key: string): RecordReadRepresentation | undefined;
  recordKey(bytes: Uint8Array, reference: RecordReadRepresentation): string;
  recordReference(key: string):
    | (RecordReadRepresentation & {
        readonly representation: Extract<
          RecordReadRepresentation["representation"],
          { kind: "layout-bound" }
        >;
      })
    | undefined;
  layoutKey(identity: string): string;
  validateLayoutKey(key: string): string;
  nodePolicy(reference: string): IndexPagePolicy;
};

export function createAdaptiveReferences(
  namespace: string,
  codec: ReferenceCodec,
  layouts?: LayoutCodec,
): AdaptiveReferences {
  storageNamespace(namespace);

  const root = `${namespace}/adaptive/v1/`,
    objectPrefix = `${root}objects/`,
    commitPrefix = `${root}commits/`,
    indexNodePrefix = `${root}indexes/nodes/`,
    layoutPrefix = `${root}layouts/`;

  function object(key: string): ObjectReferenceDescriptor {
    const value = codec.decodeObjectDescriptor(decodeToken(key, objectPrefix));
    assertUuid(value.objectId);
    if (!DIGEST.test(value.integrity.digest)) throw new Error("Invalid physical reference digest");
    return value;
  }

  function indexNode(key: string) {
    const value = codec.decodeIndexNodeDescriptor(decodeToken(key, indexNodePrefix));
    assertUuid(value.objectId);
    if (!DIGEST.test(value.integrity.digest)) throw new Error("Invalid index node digest");
    return value;
  }

  function verifyObject(value: ObjectReferenceDescriptor, bytes: Uint8Array): void {
    if (value.serializedSize !== undefined && value.serializedSize !== bytes.byteLength)
      throw new Error("Physical object size mismatch");
    if (sha256(bytes) !== value.integrity.digest)
      throw new Error("Physical object integrity check failed");
    const range =
      value.representation.kind === "layout-bound"
        ? value.representation.selectiveRead
        : value.representation.selectiveRead;
    if (range) {
      const { offset, length } = range;
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) ||
        offset < 0 ||
        length < 1 ||
        offset + length > bytes.byteLength ||
        !DIGEST.test(range.digest)
      )
        throw new Error("Invalid physical record selective-read binding");
      if (sha256(bytes.subarray(offset, offset + length)) !== range.digest)
        throw new Error("Physical record metadata integrity check failed");
    }
    if (value.representation.kind === "layout-bound") {
      const length = value.representation.metadataBytes;
      if (!Number.isSafeInteger(length) || length < 1 || length > bytes.byteLength)
        throw new Error("Invalid physical record metadata size");
      if (
        value.representation.metadataDigest &&
        sha256(bytes.subarray(0, length)) !== value.representation.metadataDigest
      )
        throw new Error("Physical record metadata integrity check failed");
    }
  }

  const references: AdaptiveReferences = {
    auxiliaryPrefixes: Object.freeze(layouts ? [layoutPrefix] : []),
    validateAuxiliary(key) {
      this.validateLayoutKey(key);
    },
    verifyAuxiliary(key, bytes) {
      const expected = this.validateLayoutKey(key);
      if (sha256(bytes) !== expected) throw new Error("Physical layout integrity check failed");
      if (!layouts) throw new Error("This codec does not support persisted layouts");
      if (layouts.identity(layouts.decode(bytes)) !== expected)
        throw new Error("Physical layout identity mismatch");
    },
    encodeObjectReference(key) {
      object(key);
      return codec.encode(key, { prefix: objectPrefix });
    },
    decodeObjectReference(bytes) {
      const key = codec.decode(bytes, { prefix: objectPrefix });
      object(key);
      return key;
    },
    manifestKey: `${namespace}/manifest`,
    statisticsKey: `${root}statistics`,
    objectPrefix,
    commitPrefix,
    indexNodePrefix,
    nodePrefix: indexNodePrefix,
    objectKey(bytes, representation) {
      const details =
        typeof representation === "object" && representation !== null ? representation : undefined;
      if (details && details.serializedSize !== bytes.byteLength)
        throw new Error("Physical object size contradicts its encoded reference descriptor");
      const digest = sha256(bytes);
      if (details && details.integrity.digest !== digest)
        throw new Error("Physical object bytes contradict their encoded reference descriptor");
      return (
        objectPrefix +
        Buffer.from(
          codec.encodeObjectDescriptor({
            objectId: uuidBytes(randomUUID()),
            serializedSize: bytes.byteLength,
            integrity: details?.integrity ?? { algorithm: "sha-256", digest },
            representation: details?.representation ?? { kind: "self-describing" },
          }),
        ).toString("base64url")
      );
    },
    recordKey(bytes, reference) {
      if (reference.representation.kind !== "layout-bound")
        throw new Error("APSE layout-bound record reference required");
      if (reference.serializedSize !== bytes.byteLength)
        throw new Error("Physical record size mismatch");
      if (sha256(bytes) !== reference.integrity.digest)
        throw new Error("Physical record integrity check failed");
      const metadataBytes = reference.representation.metadataBytes;
      if (metadataBytes < 1 || metadataBytes > bytes.byteLength)
        throw new Error("Invalid physical record metadata size");
      if (
        reference.representation.metadataDigest &&
        sha256(bytes.subarray(0, metadataBytes)) !== reference.representation.metadataDigest
      )
        throw new Error("Physical record metadata integrity check failed");
      const descriptor: ObjectReferenceDescriptor = {
        objectId: uuidBytes(randomUUID()),
        serializedSize: bytes.byteLength,
        integrity: reference.integrity,
        representation: reference.representation,
      };
      return (
        objectPrefix + Buffer.from(codec.encodeObjectDescriptor(descriptor)).toString("base64url")
      );
    },
    recordReference(key) {
      const value = object(key);
      if (value.representation.kind !== "layout-bound") return undefined;
      if (!layouts || value.serializedSize === undefined)
        throw new Error("Layout-bound object reference requires a layout codec");
      return {
        serializedSize: value.serializedSize,
        integrity: value.integrity,
        representation: value.representation,
      };
    },
    recordRepresentation(key) {
      const value = object(key);
      if (value.serializedSize === undefined) return undefined;
      if (
        value.representation.kind === "self-describing" &&
        value.representation.formatIdentity === undefined
      )
        return undefined;
      const representation =
        value.representation.kind === "layout-bound" && value.representation.metadataDigest
          ? {
              ...value.representation,
              selectiveRead: {
                kind: "authenticated-directory" as const,
                offset: 0,
                length: value.representation.metadataBytes,
                digest: value.representation.metadataDigest,
              },
            }
          : value.representation;
      return {
        serializedSize: value.serializedSize,
        integrity: value.integrity,
        representation: representation as RecordEncodingRepresentation,
      };
    },
    validateObjectKey(key) {
      codec.validate(key);
      object(key);
    },
    verifyObject(key, bytes) {
      verifyObject(object(key), bytes);
    },
    commitKey(id, bytes) {
      return (
        commitPrefix +
        Buffer.from(
          codec.encodeCommitDescriptor({
            transactionId: id,
            integrity: { algorithm: "sha-256", digest: sha256(bytes) },
          }),
        ).toString("base64url")
      );
    },
    validateCommitKey(key) {
      const descriptor = codec.decodeCommitDescriptor(decodeToken(key, commitPrefix));
      assertUuid(uuidBytes(descriptor.transactionId));
    },
    verifyCommit(key, bytes) {
      const descriptor = codec.decodeCommitDescriptor(decodeToken(key, commitPrefix));
      assertUuid(uuidBytes(descriptor.transactionId));
      if (sha256(bytes) !== descriptor.integrity.digest)
        throw new Error("Physical commit integrity check failed");
    },
    validateIndexNodeKey(key) {
      indexNode(key);
    },
    validateNodeReference(key) {
      indexNode(key);
    },
    nodeDigest(key) {
      return indexNode(key).integrity.digest;
    },
    nodeReference(bytes, policy) {
      const maxNodeBytes = policy?.maxNodeBytes ?? 65536;
      return (
        indexNodePrefix +
        Buffer.from(
          codec.encodeIndexNodeDescriptor({
            objectId: uuidBytes(randomUUID()),
            integrity: { algorithm: "sha-256", digest: sha256(bytes) },
            pagePolicy: {
              maxKeys: policy?.maxKeys ?? 4096,
              maxNodeBytes,
              leafBytes: policy?.leafBytes ?? maxNodeBytes,
              internalBytes: policy?.internalBytes ?? maxNodeBytes,
              targetOccupancy: policy?.targetOccupancy ?? 0.75,
            },
          }),
        ).toString("base64url")
      );
    },
    nodePolicy(key) {
      return indexNode(key).pagePolicy;
    },
    layoutKey(identity) {
      if (!DIGEST.test(identity)) throw new Error("Invalid physical layout identity");
      return layoutPrefix + Buffer.from(identity, "hex").toString("base64url");
    },
    validateLayoutKey(key) {
      const value = key.slice(layoutPrefix.length);
      if (!key.startsWith(layoutPrefix) || !/^[A-Za-z0-9_-]{43}$/.test(value))
        throw new Error("Foreign physical layout reference");
      const bytes = Buffer.from(value, "base64url");
      if (bytes.byteLength !== 32 || bytes.toString("base64url") !== value)
        throw new Error("Invalid physical layout reference");
      return bytes.toString("hex");
    },
  };

  return Object.freeze(references);
}
