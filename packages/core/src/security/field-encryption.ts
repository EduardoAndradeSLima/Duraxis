import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { EncryptedValueMetadata } from "../catalog/collection-schema.js";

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
  readonly #keys = new Map<string, Buffer>();
  readonly #defaultKeyId: string;

  public constructor(keys: Readonly<Record<string, Uint8Array>>) {
    if (!keys || typeof keys !== "object" || Array.isArray(keys))
      throw new TypeError("Invalid field encryption keys");
    const entries = Object.entries(keys);
    if (!entries.length) throw new Error("Field encryption requires a key");
    for (const [id, key] of entries) {
      if (!id.trim() || !(key instanceof Uint8Array) || key.byteLength !== 32)
        throw new TypeError("Invalid field encryption key");
    }
    this.#defaultKeyId = entries[0]![0];
    for (const [id, key] of entries) this.#keys.set(id, Buffer.from(key));
  }

  public hasKey(id = this.#defaultKeyId): boolean {
    return this.#keys.has(id);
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
    try {
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new Error(`Could not authenticate encrypted field: ${location.field}`);
    }
  }

  public close(): void {
    for (const key of this.#keys.values()) key.fill(0);
    this.#keys.clear();
  }
}
