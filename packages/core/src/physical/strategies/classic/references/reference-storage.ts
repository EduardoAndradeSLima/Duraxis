import { randomUUID } from "node:crypto";
import { sha256, assertDigest } from "../../../../integrity/integrity.js";
import type { LayoutCodec, ReferenceCodec } from "../../../contracts/physical-codec.js";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function classicReferences(namespace: string, codec: ReferenceCodec, layouts?: LayoutCodec) {
  const manifestKey = `${namespace}/manifest`,
    statisticsKey = `${namespace}/statistics/catalog-v1`,
    objectPrefix = `${namespace}/objects/`,
    commitPrefix = `${namespace}/commits/`,
    indexNodePrefix = `${namespace}/indexes/nodes/`;

  const indexNodePattern = new RegExp(`^${escapeRegex(indexNodePrefix)}${UUID}-([a-f0-9]{64})$`);

  const objectPattern = new RegExp(
    `^${escapeRegex(objectPrefix)}(${UUID})(?:-([a-f0-9]{64})(?:~(.+))?)?$`,
  );

  const layoutPrefix = `${namespace}/layouts/`;

  const commitPattern = new RegExp(`^${escapeRegex(commitPrefix)}(${UUID})-([a-f0-9]{64})$`);

  return Object.freeze({
    encodeObjectReference(key: string) {
      return codec.encode(key);
    },
    decodeObjectReference(bytes: Uint8Array) {
      return codec.decode(bytes);
    },
    manifestKey,
    statisticsKey,
    objectPrefix,
    commitPrefix,
    indexNodePrefix,
    nodePrefix: indexNodePrefix,
    objectKey(
      data: Uint8Array,
      representation?:
        import("../../../contracts/physical-codec.js").RecordReadRepresentation | boolean,
    ): string {
      const bound = typeof representation === "object" ? representation : undefined;
      if (bound && bound.serializedSize !== data.byteLength)
        throw new Error("Physical record size contradicts its encoded reference descriptor");
      const digest = sha256(data);
      if (bound && bound.integrity.digest !== digest)
        throw new Error("Physical record bytes contradict their encoded reference descriptor");
      let key = `${objectPrefix}${randomUUID()}-${bound?.integrity.digest ?? digest}`;
      const details = bound?.representation;

      if (representation === true || details) {
        const suffix =
          codec.objectSuffix.kind === "supported"
            ? codec.objectSuffix.create(data, details)
            : undefined;
        const required =
          representation === true ||
          details?.kind === "layout-bound" ||
          details?.selectiveRead !== undefined;
        if (suffix) key += `~${suffix}`;
        else if (required) throw new Error("Codec cannot create the requested object reference");
      }
      return key;
    },

    segmentedReference(key: string):
      | {
          readonly directoryBytes: number;
          readonly recordBytes: number;
          readonly directoryDigest?: string;
          readonly representation?: import("../../../contracts/physical-codec.js").RecordEncodingRepresentation;
        }
      | undefined {
      const match = objectPattern.exec(key);

      if (!match) throw new Error("Invalid or foreign Duraxis object reference");
      if (!match[3]) return undefined;
      const suffix = codec.objectSuffix;
      if (!suffix || suffix.kind !== "supported")
        throw new Error("Codec cannot parse object reference metadata");
      const metadata = suffix.parse(match[3]);
      return {
        directoryBytes: metadata.metadataSize,
        recordBytes: metadata.serializedSize,
        directoryDigest: metadata.metadataDigest,
        representation: metadata.representation,
      };
    },

    recordRepresentation(
      key: string,
    ): import("../../../contracts/physical-codec.js").RecordReadRepresentation | undefined {
      const match = objectPattern.exec(key);
      if (!match) throw new Error("Invalid or foreign Duraxis object reference");
      if (!match[3]) return undefined;
      const suffix = codec.objectSuffix;
      if (!suffix || suffix.kind !== "supported") return undefined;
      const metadata = suffix.parse(match[3]);
      if (!metadata.representation || !match[2]) return undefined;
      return {
        serializedSize: metadata.serializedSize,
        integrity: { algorithm: "sha-256", digest: match[2] },
        representation: metadata.representation,
      };
    },

    commitKey(id: string, data: Uint8Array): string {
      if (!new RegExp(`^${UUID}$`).test(id)) throw new Error("Invalid transaction ID");
      return `${commitPrefix}` + `${id}-${sha256(data)}`;
    },

    validateObjectKey(key: string): void {
      this.segmentedReference(key);
    },

    validateCommitKey(key: string): void {
      if (!commitPattern.test(key)) throw new Error("Invalid or foreign Duraxis commit reference");
    },

    verifyObject(key: string, data: Uint8Array): void {
      const match = objectPattern.exec(key);

      if (!match) throw new Error("Invalid or foreign Duraxis object reference");

      if (match[2])
        try {
          assertDigest(data, match[2]);
        } catch {
          throw new Error(`Duraxis object integrity check failed: ${key}`);
        }

      if (codec.objectSuffix.kind === "supported") codec.objectSuffix.verify(match[3], data);
    },

    verifyCommit(key: string, data: Uint8Array): void {
      const match = commitPattern.exec(key);

      if (!match) throw new Error("Invalid or foreign Duraxis commit reference");

      assertDigest(data, match[2]);
    },

    validateIndexNodeKey(key: string): void {
      if (!indexNodePattern.test(key))
        throw new Error("Invalid or foreign Duraxis index node reference");
    },

    validateNodeReference(ref: string): void {
      if (!indexNodePattern.test(ref)) throw new Error("Invalid or foreign B+tree node reference");
    },

    nodeDigest(ref: string): string {
      return indexNodePattern.exec(ref)![1]!;
    },

    nodeReference(bytes: Uint8Array): string {
      return `${indexNodePrefix}${randomUUID()}-${sha256(bytes)}`;
    },
    auxiliaryPrefixes: Object.freeze(layouts ? [layoutPrefix] : []),
    layoutKey(identity: string): string {
      if (!/^[a-f0-9]{64}$/.test(identity)) throw new Error("Invalid physical layout identity");
      return `${layoutPrefix}${identity}`;
    },
    validateLayoutKey(reference: string): string {
      const identity = reference.slice(layoutPrefix.length);
      if (!layouts || !reference.startsWith(layoutPrefix) || !/^[a-f0-9]{64}$/.test(identity))
        throw new Error("Foreign physical layout reference");
      return identity;
    },
    validateAuxiliary(reference: string): void {
      this.validateLayoutKey(reference);
    },
    verifyAuxiliary(reference: string, bytes: Uint8Array): void {
      const identity = this.validateLayoutKey(reference);
      if (sha256(bytes) !== identity) throw new Error("Physical layout integrity check failed");
      if (!layouts || layouts.identity(layouts.decode(bytes)) !== identity)
        throw new Error("Physical layout identity mismatch");
    },
  });
}
