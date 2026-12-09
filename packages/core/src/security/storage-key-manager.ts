import { randomUUID } from "node:crypto";
import { assertStorageKey } from "@duraxis/storage";

import { assertDigest, sha256 } from "../integrity/integrity.js";
import {
  isSegmentedRecord,
  decodeRecordDirectory,
  MAX_RECORD_DIRECTORY_BYTES,
} from "../catalog/segmented-record.js";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export class StorageKeyManager {
  public readonly namespace: string;
  public readonly manifestKey: string;
  public readonly statisticsKey: string;
  public readonly objectPrefix: string;
  public readonly commitPrefix: string;
  public readonly indexNodePrefix: string;

  private readonly indexNodePattern: RegExp;
  private readonly objectPattern: RegExp;
  private readonly commitPattern: RegExp;

  public constructor(namespace = "__duraxis/v1") {
    if (
      typeof namespace != "string" ||
      Buffer.byteLength(namespace) > 256 ||
      !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(namespace)
    )
      throw new Error("Invalid Duraxis storage namespace");

    this.namespace = namespace;
    this.manifestKey = `${namespace}/manifest`;
    this.statisticsKey = `${namespace}/statistics/catalog-v1`;
    this.objectPrefix = `${namespace}/objects/`;
    this.commitPrefix = `${namespace}/commits/`;
    this.indexNodePrefix = `${namespace}/indexes/nodes/`;

    this.indexNodePattern = new RegExp(
      `^${escapeRegex(this.indexNodePrefix)}${UUID}-([a-f0-9]{64})$`,
    );

    this.objectPattern = new RegExp(
      `^${escapeRegex(this.objectPrefix)}(${UUID})(?:-([a-f0-9]{64})(?:~([1-9][0-9]{0,5})~([1-9][0-9]{0,9})~([a-f0-9]{64}))?)?$`,
    );

    this.commitPattern = new RegExp(`^${escapeRegex(this.commitPrefix)}(${UUID})-([a-f0-9]{64})$`);
    Object.freeze(this);
  }

  public validateLogicalKey(key: string): void {
    assertStorageKey(key);

    if (key == "__duraxis" || key.startsWith("__duraxis/"))
      throw new Error("Reserved Duraxis logical key namespace");
  }

  public validateIndexEntryKey(key: string): void {
    if (/^__duraxis\/metadata\/[a-z][a-z0-9-]{0,63}$/.test(key)) return;
    this.validateLogicalKey(key);
  }

  public objectKey(data: Uint8Array, segmented = false): string {
    const key = `${this.objectPrefix}${randomUUID()}-${sha256(data)}`;

    if (!segmented) return key;
    if (!isSegmentedRecord(data)) throw new Error("Invalid segmented object encoding");

    const length = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(8, false);

    decodeRecordDirectory(data.subarray(0, length));
    return `${key}~${length}~${data.byteLength}~${sha256(data.subarray(0, length))}`;
  }

  public segmentedReference(key: string):
    | {
        readonly directoryBytes: number;
        readonly recordBytes: number;
        readonly directoryDigest: string;
      }
    | undefined {
    const match = this.objectPattern.exec(key);

    if (!match) throw new Error("Invalid or foreign Duraxis object reference");
    if (!match[3]) return undefined;

    const directoryBytes = Number(match[3]);

    if (directoryBytes < 16 || directoryBytes > MAX_RECORD_DIRECTORY_BYTES)
      throw new Error("Invalid segmented reference directory size");

    const recordBytes = Number(match[4]);

    if (!Number.isSafeInteger(recordBytes) || recordBytes < directoryBytes)
      throw new Error("Invalid segmented reference record size");

    return { directoryBytes, recordBytes, directoryDigest: match[5]! };
  }

  public commitKey(id: string, data: Uint8Array): string {
    if (!new RegExp(`^${UUID}$`).test(id)) throw new Error("Invalid transaction ID");
    return `${this.commitPrefix}` + `${id}-${sha256(data)}`;
  }

  public validateObjectKey(key: string): void {
    this.segmentedReference(key);
  }

  public validateCommitKey(key: string): void {
    if (!this.commitPattern.test(key))
      throw new Error("Invalid or foreign Duraxis commit reference");
  }

  public verifyObject(key: string, data: Uint8Array): void {
    const match = this.objectPattern.exec(key);

    if (!match) throw new Error("Invalid or foreign Duraxis object reference");

    if (match[2])
      try {
        assertDigest(data, match[2]);
      } catch {
        throw new Error(`Duraxis object integrity check failed: ${key}`);
      }

    if (match[3]) {
      const reference = this.segmentedReference(key)!;

      if (data.byteLength !== reference.recordBytes)
        throw new Error("Segmented reference record size mismatch");

      assertDigest(data.subarray(0, reference.directoryBytes), reference.directoryDigest);

      const directory = decodeRecordDirectory(data.subarray(0, reference.directoryBytes));

      if (data.byteLength !== directory.directoryBytes + directory.payloadBytes)
        throw new Error("Segmented record size mismatch");
    }
  }

  public verifyCommit(key: string, data: Uint8Array): void {
    const match = this.commitPattern.exec(key);

    if (!match) throw new Error("Invalid or foreign Duraxis commit reference");

    assertDigest(data, match[2]);
  }

  public validateIndexNodeKey(key: string): void {
    if (!this.indexNodePattern.test(key))
      throw new Error("Invalid or foreign Duraxis index node reference");
  }
}
