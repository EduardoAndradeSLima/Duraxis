import { describe, expect, it } from "vitest";
import { FieldEncryption } from "../security/field-encryption.js";

const location = { collection: "readers", recordKey: "r1", field: "notes" };
const plaintext = Buffer.from("Devolução agendada");
const first = Buffer.alloc(32, 1);
const second = Buffer.alloc(32, 2);

describe("randomized field encryption", () => {
  it("persists the resolved key and uses a fresh nonce for each write", () => {
    const writer = new FieldEncryption({ first, second });
    const a = writer.encrypt(location, plaintext);
    const b = writer.encrypt(location, plaintext);
    expect(a).toMatchObject({ version: 1, keyId: "first" });
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    const reader = new FieldEncryption({ second, first });
    expect(reader.decrypt(location, JSON.parse(JSON.stringify(a)))).toEqual(plaintext);
    const explicit = writer.encrypt(location, plaintext, "second");
    expect(explicit.keyId).toBe("second");
    expect(reader.decrypt(location, explicit)).toEqual(plaintext);
  });

  it("binds each value to its collection, record, field and key identifier", () => {
    const encryption = new FieldEncryption({ first, alias: first });
    const value = encryption.encrypt(location, plaintext);
    for (const change of [{ collection: "staff" }, { recordKey: "r2" }, { field: "address" }])
      expect(() => encryption.decrypt({ ...location, ...change }, value)).toThrow(/authenticate/);
    expect(() => encryption.decrypt(location, { ...value, keyId: "alias" })).toThrow(
      /authenticate/,
    );
  });

  it("rejects an unknown format, malformed data and modified ciphertext", () => {
    const encryption = new FieldEncryption({ first });
    const value = encryption.encrypt(location, plaintext);
    expect(() => encryption.decrypt(location, { ...value, version: 2 })).toThrow(/version/);
    for (const change of [{ tag: "" }, { nonce: "!" }, { ciphertext: value.ciphertext + "=" }])
      expect(() => encryption.decrypt(location, { ...value, ...change })).toThrow(/Invalid/);
    const bytes = Buffer.from(value.ciphertext, "base64url");
    bytes[0] = bytes[0]! ^ 1;
    expect(() =>
      encryption.decrypt(location, { ...value, ciphertext: bytes.toString("base64url") }),
    ).toThrow(/authenticate/);
  });

  it("rejects missing and invalid keys on setup, write and read", () => {
    expect(() => new FieldEncryption({})).toThrow(/requires a key/);
    expect(() => new FieldEncryption({ first, second: Buffer.alloc(31) })).toThrow(/Invalid/);
    expect(() => new FieldEncryption({ " ": first })).toThrow(/Invalid/);
    const encryption = new FieldEncryption({ first });
    expect(() => encryption.encrypt(location, plaintext, "missing")).toThrow(/Missing/);
    const value = encryption.encrypt(location, plaintext);
    expect(() => new FieldEncryption({ second }).decrypt(location, value)).toThrow(/Missing/);
    expect(() => new FieldEncryption({ first: second }).decrypt(location, value)).toThrow(
      /authenticate/,
    );
  });

  it("owns its key copies and releases them on close", () => {
    const key = Buffer.from(first);
    const encryption = new FieldEncryption({ key });
    key.fill(3);
    const value = encryption.encrypt(location, plaintext);
    expect(new FieldEncryption({ key: first }).decrypt(location, value)).toEqual(plaintext);
    encryption.close();
    expect(key).toEqual(Buffer.alloc(32, 3));
    expect(() => encryption.encrypt(location, plaintext)).toThrow(/Missing/);
    expect(() => encryption.decrypt(location, value)).toThrow(/Missing/);
  });
});
