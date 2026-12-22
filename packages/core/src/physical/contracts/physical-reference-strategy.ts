import type { BPlusTreeOptions } from "../../indexes/bptree/bptree-node.js";
import type { IndexPagePolicy } from "./index-storage-strategy.js";
import type { RecordReadRepresentation } from "./physical-codec.js";

export interface PhysicalReferenceStrategy {
  layoutKey?(identity: string): string;
  validateLayoutKey?(reference: string): string;
  readonly auxiliaryPrefixes?: readonly string[];
  validateAuxiliary?(reference: string): void;
  verifyAuxiliary?(reference: string, bytes: Uint8Array): void;
  encodeObjectReference(reference: string): Uint8Array;
  decodeObjectReference(bytes: Uint8Array): string;
  readonly manifestKey: string;
  readonly statisticsKey: string;
  readonly objectPrefix: string;
  readonly commitPrefix: string;
  readonly indexNodePrefix: string;
  readonly nodePrefix: string;
  objectKey(bytes: Uint8Array, representation?: RecordReadRepresentation | boolean): string;
  recordRepresentation?(reference: string): RecordReadRepresentation | undefined;
  validateObjectKey(reference: string): void;
  verifyObject(reference: string, bytes: Uint8Array): void;
  commitKey(id: string, bytes: Uint8Array): string;
  validateCommitKey(reference: string): void;
  verifyCommit(reference: string, bytes: Uint8Array): void;
  validateIndexNodeKey(reference: string): void;
  validateNodeReference(reference: string): void;
  nodeDigest(reference: string): string;
  nodeReference(bytes: Uint8Array, policy?: BPlusTreeOptions): string;
  nodePolicy?(reference: string): IndexPagePolicy;
}
