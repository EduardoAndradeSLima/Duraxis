import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { EncryptedValueMetadata } from "../catalog/collection-schema-model.js";
import type { QueryContext } from "../query/context/query-context.js";
import type { ResourceScope } from "../resources/resource-manager.js";
import type { Transaction } from "../transactions/transaction.js";

type Operation = Transaction | QueryContext;

export interface EncryptedField extends EncryptedValueMetadata {
  readonly nonce: string;
  readonly ciphertext: string;
  readonly tag: string;
}

interface FieldLocation {
  readonly namespace: string;
  readonly collection: string;
  readonly recordKey: string;
  readonly field: string;
}

const version = 1;
const nonceBytes = 12;
const tagBytes = 16;

function associatedData(location: FieldLocation, keyId: string): Buffer {
  return Buffer.from(
    JSON.stringify([
      "duraxis.field",
      version,
      keyId,
      location.namespace,
      location.collection,
      location.recordKey,
      location.field,
    ]),
  );
}

function decode(value: string, size?: number): Buffer {
  if (typeof value !== "string") throw new Error("Invalid encrypted field");
  const bytes = Buffer.from(value, "base64url");
  if ((size !== undefined && bytes.length !== size) || bytes.toString("base64url") !== value)
    throw new Error("Invalid encrypted field");
  return bytes;
}

export class FieldEncryption {
  // Bind the database-owned keyring without exposing it in public constructor options.
  static readonly #operations = new WeakMap<Operation, FieldEncryption>();

  public static forOperation(operation: Operation): FieldEncryption | undefined {
    return this.#operations.get(operation);
  }

  public bind(operation: Operation): void {
    FieldEncryption.#operations.set(operation, this);
  }

  readonly #keys = new Map<string, Buffer>();
  readonly #defaultKeyId: string;
  // One fixed 32-byte digest per keyring, independent of the number of inspections.
  // The traversal pays for its construction; the digest lives with the copied keys.
  #inspectionIdentity?: Buffer;

  public constructor(
    keys: Readonly<Record<string, Uint8Array>>,
    public readonly namespace: string,
    activeKeyId?: string,
  ) {
    if (!keys || typeof keys !== "object" || Array.isArray(keys))
      throw new TypeError("Invalid field encryption keys");
    const entries = Object.entries(keys);
    if (!entries.length) throw new Error("Field encryption requires a key");
    for (const [id, key] of entries) {
      if (!id.trim() || !(key instanceof Uint8Array) || key.byteLength !== 32)
        throw new TypeError("Invalid field encryption key");
    }
    if (activeKeyId !== undefined && !entries.some(([id]) => id === activeKeyId))
      throw new TypeError("Invalid active field encryption key");
    this.#defaultKeyId = activeKeyId ?? entries[0]![0];
    for (const [id, key] of entries) this.#keys.set(id, Buffer.from(key));
  }

  // A resumed scan skips previously authenticated values. Bind their key configuration
  // to the snapshot without exposing a standalone keyring identifier in the cursor.
  public inspectionBinding(snapshotBinding: string, resources: ResourceScope): string {
    if (!this.#inspectionIdentity) {
      let longest = 0;
      for (const id of this.#keys.keys()) longest = Math.max(longest, id.length);
      // Allow two reference arrays for sorting. Only one escaped ID and its UTF-8
      // encoding are needed at a time, including the default ID.
      const reservation = resources.reserve({
        workingBytes: this.#keys.size * 2 * 8 + (longest * 6 + 2) * 3,
      });
      try {
        const hash = createHash("sha256").update(JSON.stringify(this.#defaultKeyId));
        for (const id of [...this.#keys.keys()].sort()) {
          hash.update(JSON.stringify(id)).update(this.#keys.get(id)!);
        }
        this.#inspectionIdentity = hash.digest();
      } finally {
        reservation.release();
      }
    }
    return createHash("sha256")
      .update(snapshotBinding)
      .update(this.#inspectionIdentity)
      .digest("hex");
  }

  public isActiveKey(id: string): boolean {
    return id === this.#defaultKeyId;
  }

  public hasKey(id = this.#defaultKeyId): boolean {
    return this.#keys.has(id);
  }

  public associatedDataBudget(location: FieldLocation, keyId = this.#defaultKeyId): number {
    // JSON escapes use at most six characters per code unit. Allow for the
    // UTF-16 string and its UTF-8 buffer, including the fixed format labels.
    if (typeof keyId !== "string") throw new Error("Invalid encrypted field");
    const units =
      keyId.length +
      location.namespace.length +
      location.collection.length +
      location.recordKey.length +
      location.field.length;
    return (units * 6 + 64) * 3;
  }

  #key(id: string): Buffer {
    const key = this.#keys.get(id);
    if (!key) throw new Error("Missing field encryption key");
    return key;
  }

  public encrypt(
    location: FieldLocation,
    plaintext: Uint8Array,
    keyId = this.#defaultKeyId,
  ): EncryptedField {
    const nonce = randomBytes(nonceBytes);
    const cipher = createCipheriv("aes-256-gcm", this.#key(keyId), nonce, {
      authTagLength: tagBytes,
    });
    cipher.setAAD(associatedData(location, keyId));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return {
      version,
      keyId,
      nonce: nonce.toString("base64url"),
      ciphertext: ciphertext.toString("base64url"),
      tag: cipher.getAuthTag().toString("base64url"),
    };
  }

  public decrypt(location: FieldLocation, value: EncryptedField): Buffer {
    if (value?.version !== version) throw new Error("Unsupported encrypted field version");
    const key = this.#key(value.keyId);
    const decipher = createDecipheriv("aes-256-gcm", key, decode(value.nonce, nonceBytes), {
      authTagLength: tagBytes,
    });
    decipher.setAAD(associatedData(location, value.keyId));
    decipher.setAuthTag(decode(value.tag, tagBytes));
    const ciphertext = decode(value.ciphertext);
    let plaintext: Buffer | undefined;
    try {
      plaintext = decipher.update(ciphertext);
      // Transfer ownership only after authentication, avoiding a copy for an empty tail.
      const tail = decipher.final();
      if (!tail.length) return plaintext;
      try {
        return Buffer.concat([plaintext, tail]);
      } finally {
        plaintext.fill(0);
        tail.fill(0);
      }
    } catch {
      plaintext?.fill(0);
      throw new Error(`Could not authenticate encrypted field: ${location.field}`);
    }
  }

  public close(): void {
    this.#inspectionIdentity?.fill(0);
    this.#inspectionIdentity = undefined;
    for (const key of this.#keys.values()) key.fill(0);
    this.#keys.clear();
  }
}
