import type {
  IndexNodeReferenceDescriptor,
  CommitReferenceDescriptor,
  ObjectReferenceDescriptor,
  ReferenceCodec,
} from "../../contracts/physical-codec.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const digestPattern = /^[0-9a-f]{64}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function assertObjectId(value: Uint8Array): void {
  if (!(value instanceof Uint8Array) || value.byteLength !== 16)
    throw new Error("Invalid physical object identity");
}

function assertDigest(value: string): void {
  if (!digestPattern.test(value)) throw new Error("Invalid physical reference digest");
}

function assertRepresentation(
  value: unknown,
): asserts value is ObjectReferenceDescriptor["representation"] {
  if (!value || typeof value !== "object") throw new Error("Invalid object representation");
  const representation = value as Record<string, unknown>;
  if (representation.kind === "self-describing") {
    if (
      representation.formatIdentity !== undefined &&
      (typeof representation.formatIdentity !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(representation.formatIdentity))
    )
      throw new Error("Invalid self-describing format identity");
    assertSelectiveRead(representation.selectiveRead);
    return;
  }
  if (
    representation.kind !== "layout-bound" ||
    typeof representation.layoutIdentity !== "string" ||
    !digestPattern.test(representation.layoutIdentity) ||
    !Number.isSafeInteger(representation.metadataBytes) ||
    (representation.metadataBytes as number) < 1 ||
    (representation.metadataDigest !== undefined &&
      (typeof representation.metadataDigest !== "string" ||
        !digestPattern.test(representation.metadataDigest)))
  )
    throw new Error("Invalid layout-bound object representation");
  assertSelectiveRead(representation.selectiveRead);
  if (
    representation.selectiveRead &&
    (representation.metadataDigest !==
      (representation.selectiveRead as { digest: string }).digest ||
      representation.metadataBytes !== (representation.selectiveRead as { length: number }).length)
  )
    throw new Error("Contradictory layout selective-read metadata");
}

function assertSelectiveRead(value: unknown): void {
  if (value === undefined) return;
  if (
    !value ||
    typeof value !== "object" ||
    (value as Record<string, unknown>).kind !== "authenticated-directory" ||
    !Number.isSafeInteger((value as Record<string, unknown>).offset) ||
    ((value as Record<string, unknown>).offset as number) < 0 ||
    !Number.isSafeInteger((value as Record<string, unknown>).length) ||
    ((value as Record<string, unknown>).length as number) < 1 ||
    typeof (value as Record<string, unknown>).digest !== "string" ||
    !digestPattern.test((value as Record<string, unknown>).digest as string)
  )
    throw new Error("Invalid selective-read representation descriptor");
}

function assertPagePolicy(
  value: unknown,
): asserts value is IndexNodeReferenceDescriptor["pagePolicy"] {
  if (!value || typeof value !== "object") throw new Error("Invalid physical page policy");
  const policy = value as Record<string, unknown>;
  if (
    !Number.isInteger(policy.maxKeys) ||
    (policy.maxKeys as number) < 3 ||
    (policy.maxKeys as number) > 4096 ||
    !Number.isInteger(policy.maxNodeBytes) ||
    (policy.maxNodeBytes as number) < 256 ||
    (policy.maxNodeBytes as number) > 1024 * 1024 ||
    !Number.isInteger(policy.leafBytes) ||
    (policy.leafBytes as number) < 256 ||
    (policy.leafBytes as number) > (policy.maxNodeBytes as number) ||
    !Number.isInteger(policy.internalBytes) ||
    (policy.internalBytes as number) < 256 ||
    (policy.internalBytes as number) > (policy.maxNodeBytes as number) ||
    typeof policy.targetOccupancy !== "number" ||
    !Number.isFinite(policy.targetOccupancy) ||
    policy.targetOccupancy < 0.5 ||
    policy.targetOccupancy > 0.95 ||
    !Number.isInteger(policy.targetOccupancy * 10000)
  )
    throw new Error("Invalid physical page policy");
}

function objectDescriptor(value: unknown): ObjectReferenceDescriptor {
  if (!value || typeof value !== "object") throw new Error("Invalid physical object descriptor");
  const descriptor = value as Record<string, unknown>;
  assertRepresentation(descriptor.representation);
  const integrity = descriptor.integrity as { algorithm?: unknown; digest?: unknown } | undefined;
  if (integrity?.algorithm !== "sha-256" || typeof integrity.digest !== "string")
    throw new Error("Invalid physical object integrity descriptor");
  assertDigest(integrity.digest);
  if (
    descriptor.serializedSize !== undefined &&
    (!Number.isSafeInteger(descriptor.serializedSize) || (descriptor.serializedSize as number) < 0)
  )
    throw new Error("Invalid physical object size");
  const objectId = descriptor.objectId;
  if (typeof objectId !== "string") throw new Error("Invalid physical object identity");
  const decodedId = Buffer.from(objectId, "base64url");
  if (decodedId.byteLength !== 16 || decodedId.toString("base64url") !== objectId)
    throw new Error("Invalid physical object identity");
  return {
    objectId: Uint8Array.from(decodedId),
    ...(descriptor.serializedSize === undefined
      ? {}
      : { serializedSize: descriptor.serializedSize as number }),
    integrity: { algorithm: "sha-256", digest: integrity.digest },
    representation: descriptor.representation,
  };
}

function indexNodeDescriptor(value: unknown): IndexNodeReferenceDescriptor {
  if (!value || typeof value !== "object") throw new Error("Invalid index node descriptor");
  const descriptor = value as Record<string, unknown>;
  const integrity = descriptor.integrity as { algorithm?: unknown; digest?: unknown } | undefined;
  if (integrity?.algorithm !== "sha-256" || typeof integrity.digest !== "string")
    throw new Error("Invalid index node integrity descriptor");
  assertDigest(integrity.digest);
  const objectId = descriptor.objectId;
  if (typeof objectId !== "string") throw new Error("Invalid index node identity");
  const decodedId = Buffer.from(objectId, "base64url");
  if (decodedId.byteLength !== 16 || decodedId.toString("base64url") !== objectId)
    throw new Error("Invalid index node identity");
  assertPagePolicy(descriptor.pagePolicy);
  return {
    objectId: Uint8Array.from(decodedId),
    integrity: { algorithm: "sha-256", digest: integrity.digest },
    pagePolicy: Object.freeze({ ...descriptor.pagePolicy }),
  };
}

export const utf8ReferenceCodec: ReferenceCodec = Object.freeze<ReferenceCodec>({
  objectSuffix: { kind: "unsupported" },
  encode(value) {
    return encoder.encode(value);
  },
  decode(bytes) {
    return decoder.decode(bytes);
  },
  validate(value) {
    if (!value || value.includes("\0")) throw new Error("Invalid physical reference");
  },
  encodeObjectDescriptor(value) {
    assertObjectId(value.objectId);
    assertDigest(value.integrity.digest);
    assertRepresentation(value.representation);
    return encoder.encode(
      JSON.stringify({
        objectId: Buffer.from(value.objectId).toString("base64url"),
        serializedSize: value.serializedSize,
        integrity: value.integrity,
        representation: value.representation,
      }),
    );
  },
  decodeObjectDescriptor(bytes) {
    return objectDescriptor(JSON.parse(decoder.decode(bytes)));
  },
  encodeIndexNodeDescriptor(value) {
    assertObjectId(value.objectId);
    assertDigest(value.integrity.digest);
    assertPagePolicy(value.pagePolicy);
    return encoder.encode(
      JSON.stringify({
        objectId: Buffer.from(value.objectId).toString("base64url"),
        integrity: value.integrity,
        pagePolicy: value.pagePolicy,
      }),
    );
  },
  decodeIndexNodeDescriptor(bytes) {
    return indexNodeDescriptor(JSON.parse(decoder.decode(bytes)));
  },
  encodeCommitDescriptor(value) {
    if (!uuidPattern.test(value.transactionId)) throw new Error("Invalid transaction identity");
    assertDigest(value.integrity.digest);
    return encoder.encode(JSON.stringify(value));
  },
  decodeCommitDescriptor(bytes) {
    const value = JSON.parse(decoder.decode(bytes)) as CommitReferenceDescriptor;
    if (
      !value ||
      !uuidPattern.test(value.transactionId) ||
      value.integrity?.algorithm !== "sha-256" ||
      typeof value.integrity.digest !== "string"
    )
      throw new Error("Invalid commit reference descriptor");
    assertDigest(value.integrity.digest);
    return value;
  },
});
