import type {
  CommitReferenceDescriptor,
  IndexNodeReferenceDescriptor,
  ObjectReferenceDescriptor,
} from "../../contracts/physical-codec.js";
import { decodePagePolicy, encodePagePolicy, POLICY_BYTES } from "./policy-format.js";
import { BinaryReader, BinaryWriter, bounded } from "./binary-format.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  DIGEST = /^[0-9a-f]{64}$/;

function assertObjectId(value: Uint8Array): void {
  const hex = Buffer.from(value).toString("hex"),
    id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  if (value.byteLength !== 16 || !UUID.test(id)) throw new Error("Invalid APSE object identity");
}

function digestBytes(value: string): Uint8Array {
  if (!DIGEST.test(value)) throw new Error("Invalid APSE reference digest");
  return Buffer.from(value, "hex");
}

function encodeObjectDescriptor(value: ObjectReferenceDescriptor): Uint8Array {
  assertObjectId(value.objectId);
  const digest = digestBytes(value.integrity.digest);
  if (value.representation.kind === "self-describing") {
    const writer = new BinaryWriter(49);
    writer.u8(0);
    writer.bytes(value.objectId);
    writer.bytes(digest);
    return writer.finish();
  }

  const representation = value.representation,
    layout = digestBytes(representation.layoutIdentity),
    serializedSize = bounded(value.serializedSize ?? 0),
    metadataBytes = bounded(representation.metadataBytes, 256 * 1024);
  if (!serializedSize || metadataBytes < 52 || metadataBytes > serializedSize)
    throw new Error("Invalid APSE record reference lengths");

  const metadataDigest =
      representation.metadataDigest === undefined
        ? undefined
        : digestBytes(representation.metadataDigest),
    writer = new BinaryWriter(metadataDigest ? 121 : 89);
  writer.u8(metadataDigest ? 2 : 1);
  writer.bytes(value.objectId);
  writer.bytes(digest);
  writer.bytes(layout);
  writer.u32(serializedSize);
  writer.u32(metadataBytes);
  if (metadataDigest) writer.bytes(metadataDigest);
  return writer.finish();
}

function decodeObjectDescriptor(bytes: Uint8Array): ObjectReferenceDescriptor {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("Invalid APSE object reference bytes");
  const reader = new BinaryReader(bytes),
    mode = reader.u8();
  if (mode > 2 || bytes.byteLength !== [49, 89, 121][mode])
    throw new Error("Invalid APSE object reference kind");
  const objectId = reader.bytes(16),
    recordDigest = Buffer.from(reader.bytes(32)).toString("hex");
  assertObjectId(objectId);
  digestBytes(recordDigest);
  if (!mode) {
    reader.end();
    return {
      objectId,
      integrity: { algorithm: "sha-256", digest: recordDigest },
      representation: { kind: "self-describing" },
    };
  }

  const layoutIdentity = Buffer.from(reader.bytes(32)).toString("hex"),
    serializedSize = bounded(reader.u32()),
    metadataBytes = bounded(reader.u32(), 256 * 1024),
    metadataDigest = mode === 2 ? Buffer.from(reader.bytes(32)).toString("hex") : undefined;
  digestBytes(layoutIdentity);
  if (metadataDigest) digestBytes(metadataDigest);
  if (!serializedSize || metadataBytes < 52 || metadataBytes > serializedSize)
    throw new Error("Invalid APSE record reference lengths");
  reader.end();
  return {
    objectId,
    serializedSize,
    integrity: { algorithm: "sha-256", digest: recordDigest },
    representation: {
      kind: "layout-bound",
      layoutIdentity,
      metadataBytes,
      ...(metadataDigest === undefined ? {} : { metadataDigest }),
    },
  };
}

function encodeIndexNodeDescriptor(value: IndexNodeReferenceDescriptor): Uint8Array {
  assertObjectId(value.objectId);
  const writer = new BinaryWriter(48 + POLICY_BYTES);
  writer.bytes(value.objectId);
  writer.bytes(digestBytes(value.integrity.digest));
  writer.bytes(
    encodePagePolicy({
      maxKeys: value.pagePolicy.maxKeys,
      maxNodeBytes: value.pagePolicy.maxNodeBytes,
      leafBytes: value.pagePolicy.leafBytes,
      internalBytes: value.pagePolicy.internalBytes,
      targetOccupancy: value.pagePolicy.targetOccupancy,
    }),
  );
  return writer.finish();
}

function decodeIndexNodeDescriptor(bytes: Uint8Array): IndexNodeReferenceDescriptor {
  if (bytes.byteLength !== 48 + POLICY_BYTES) throw new Error("Invalid APSE index node reference");
  const reader = new BinaryReader(bytes),
    objectId = reader.bytes(16),
    digest = Buffer.from(reader.bytes(32)).toString("hex"),
    pagePolicy = decodePagePolicy(reader.bytes(POLICY_BYTES));
  assertObjectId(objectId);
  digestBytes(digest);
  reader.end();
  return { objectId, integrity: { algorithm: "sha-256", digest }, pagePolicy };
}

function encodeCommitDescriptor(value: CommitReferenceDescriptor): Uint8Array {
  if (!UUID.test(value.transactionId)) throw new Error("Invalid APSE transaction ID");
  const writer = new BinaryWriter(48);
  writer.bytes(Buffer.from(value.transactionId.replaceAll("-", ""), "hex"));
  writer.bytes(digestBytes(value.integrity.digest));
  return writer.finish();
}

function decodeCommitDescriptor(bytes: Uint8Array): CommitReferenceDescriptor {
  if (bytes.byteLength !== 48) throw new Error("Invalid APSE commit reference");
  const reader = new BinaryReader(bytes),
    raw = Buffer.from(reader.bytes(16)).toString("hex"),
    transactionId = `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`,
    digest = Buffer.from(reader.bytes(32)).toString("hex");
  assertObjectId(Buffer.from(raw, "hex"));
  digestBytes(digest);
  reader.end();
  return { transactionId, integrity: { algorithm: "sha-256", digest } };
}

export const binaryReferenceFormat = Object.freeze({
  encodeObjectDescriptor,
  decodeObjectDescriptor,
  encodeIndexNodeDescriptor,
  decodeIndexNodeDescriptor,
  encodeCommitDescriptor,
  decodeCommitDescriptor,
});
