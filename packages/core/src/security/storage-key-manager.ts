import { storageNamespace } from "./storage-namespace.js";
import { classicReferences } from "../physical/strategies/classic/references/reference-storage.js";
import {
  createObjectSuffix,
  parseObjectSuffix,
  verifyObjectSuffix,
} from "../physical/codecs/segmented/segmented-format.js";
import { utf8ReferenceCodec } from "../physical/codecs/shared/basic-codec-components.js";

export class StorageKeyManager {
  public readonly namespace: string;
  public readonly manifestKey: string;
  public readonly statisticsKey: string;
  public readonly objectPrefix: string;
  public readonly commitPrefix: string;
  public readonly indexNodePrefix: string;
  private readonly references: ReturnType<typeof classicReferences>;
  private readonly scope;

  public constructor(namespace = "__duraxis/v1") {
    const context = storageNamespace(namespace);
    const references = classicReferences(context.namespace, {
      ...utf8ReferenceCodec,
      objectSuffix: {
        kind: "supported",
        create: createObjectSuffix,
        parse: parseObjectSuffix,
        verify: verifyObjectSuffix,
      },
    });

    this.namespace = context.namespace;
    this.manifestKey = references.manifestKey;
    this.statisticsKey = references.statisticsKey;
    this.objectPrefix = references.objectPrefix;
    this.commitPrefix = references.commitPrefix;
    this.indexNodePrefix = references.indexNodePrefix;
    this.scope = context;
    this.references = references;

    Object.freeze(this);
  }

  public validateLogicalKey(key: string): void {
    this.scope.validateLogicalKey(key);
  }

  public validateIndexEntryKey(key: string): void {
    this.scope.validateIndexEntryKey(key);
  }

  public objectKey(data: Uint8Array, segmented = false): string {
    return this.references.objectKey(data, segmented);
  }

  public segmentedReference(key: string) {
    return this.references.segmentedReference(key);
  }

  public commitKey(id: string, data: Uint8Array): string {
    return this.references.commitKey(id, data);
  }

  public validateObjectKey(key: string): void {
    this.references.validateObjectKey(key);
  }

  public validateCommitKey(key: string): void {
    this.references.validateCommitKey(key);
  }

  public verifyObject(key: string, data: Uint8Array): void {
    this.references.verifyObject(key, data);
  }

  public verifyCommit(key: string, data: Uint8Array): void {
    this.references.verifyCommit(key, data);
  }

  public validateIndexNodeKey(key: string): void {
    this.references.validateIndexNodeKey(key);
  }
}
