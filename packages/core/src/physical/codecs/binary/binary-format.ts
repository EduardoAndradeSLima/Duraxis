import { createHash, timingSafeEqual } from "node:crypto";
import { addBPlusTreeProfileCount as profile } from "../../../indexes/bptree/profile-counters.js";

export const MAX_BINARY_BYTES = 16 * 1024 * 1024;
export const MAX_BINARY_ITEMS = 65_536;
export const MAX_BINARY_DEPTH = 64;
const loneSurrogate = /[\uD800-\uDFFF]/u;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// DBM supplies the field type and DBF supplies the byte length, so known string
// fields need neither a JSON value tag nor a repeated string length.
export function encodeText(value: string): Uint8Array {
  const size = encodedTextSize(value);
  profile("binaryWriterAllocations");
  profile("binaryWriterAllocatedBytes", size);
  profile("bufferAllocations");
  profile("bufferAllocatedBytes", size);
  const bytes = Buffer.allocUnsafe(size);
  writeText(value, bytes, 0);
  return bytes;
}

export function encodedTextSize(value: string): number {
  const wide = loneSurrogate.test(value);
  return bounded(1 + (wide ? value.length * 2 : Buffer.byteLength(value)));
}

export function writeText(value: string, target: Uint8Array, offset: number): number {
  const wide = loneSurrogate.test(value),
    size = encodedTextSize(value),
    end = bounded(offset + size, target.length);
  if (offset < 0 || end > target.length) throw new Error("APSE writer overflow");
  const bytes = Buffer.from(target.buffer, target.byteOffset + offset, size);
  bytes[0] = wide ? 1 : 0;
  bytes.write(value, 1, wide ? "utf16le" : "utf8");
  return size;
}
export function decodeText(bytes: Uint8Array): string {
  if (!bytes.length) throw new Error("Missing APSE text encoding");
  if (bytes[0] === 0) return utf8.decode(bytes.subarray(1));
  if (bytes[0] !== 1 || (bytes.length - 1) % 2) throw new Error("Invalid APSE text encoding");
  const text = Buffer.from(bytes.buffer, bytes.byteOffset + 1, bytes.length - 1).toString(
    "utf16le",
  );
  if (!loneSurrogate.test(text)) throw new Error("Noncanonical APSE text encoding");
  return text;
}

export function digest(bytes: Uint8Array): Uint8Array {
  profile("sha256Calls");
  profile("sha256InputBytes", bytes.length);
  return createHash("sha256").update(bytes).digest();
}

export function authenticate(bytes: Uint8Array, expected: Uint8Array): void {
  if (expected.length !== 32 || !timingSafeEqual(digest(bytes), expected))
    throw new Error("APSE integrity failure");
}

export function bounded(value: number, max = MAX_BINARY_BYTES): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > max)
    throw new Error("APSE binary limit exceeded");

  return value;
}

export class BinaryWriter {
  private position = 0;

  private readonly data: Uint8Array;
  private readonly view: DataView;

  public constructor(size: number | Uint8Array) {
    this.data = typeof size === "number" ? new Uint8Array(bounded(size)) : size;
    if (typeof size === "number") {
      profile("binaryWriterAllocations");
      profile("binaryWriterAllocatedBytes", size);
      profile("bufferAllocations");
      profile("bufferAllocatedBytes", size);
    }
    this.view = new DataView(this.data.buffer, this.data.byteOffset, this.data.byteLength);
  }

  private claim(size: number): number {
    bounded(size);

    if (size > this.data.length - this.position) throw new Error("APSE writer overflow");

    const offset = this.position;
    this.position += size;

    return offset;
  }

  public u8(value: number): void {
    this.view.setUint8(this.claim(1), bounded(value, 255));
  }

  public u16(value: number): void {
    this.view.setUint16(this.claim(2), bounded(value, 65535), true);
  }

  public u32(value: number): void {
    this.view.setUint32(this.claim(4), bounded(value, 0xffffffff), true);
  }

  public f64(value: number): void {
    if (!Number.isFinite(value)) throw new Error("APSE nonfinite number");
    this.view.setFloat64(this.claim(8), value, true);
  }

  public bytes(value: Uint8Array): void {
    profile("byteCopyCalls");
    profile("copiedBytes", value.length);
    this.data.set(value, this.claim(value.length));
  }

  public varint(value: number): void {
    bounded(value, Number.MAX_SAFE_INTEGER);

    while (value >= 128) {
      this.u8((value % 128) + 128);
      value = Math.floor(value / 128);
    }

    this.u8(value);
  }

  public string(value: string): void {
    if (loneSurrogate.test(value)) {
      this.u8(1);
      this.varint(value.length);

      for (let i = 0; i < value.length; i++) this.u16(value.charCodeAt(i));
    } else {
      this.u8(0);

      const bytes = Buffer.from(value, "utf8");
      profile("bufferAllocations");
      profile("bufferAllocatedBytes", bytes.length);
      profile("stringConversions");
      profile("stringConversionBytes", bytes.length);

      this.varint(bytes.length);
      this.bytes(bytes);
    }
  }

  public finish(): Uint8Array {
    if (this.position !== this.data.length) throw new Error("APSE writer size mismatch");
    return this.data;
  }

  public appendDigest(): void {
    this.bytes(digest(this.data.subarray(0, this.position)));
  }
}

export class BinaryReader {
  private position = 0;

  private readonly view: DataView;

  public constructor(
    private readonly data: Uint8Array,
    maxBytes = MAX_BINARY_BYTES,
  ) {
    bounded(data.length, bounded(maxBytes));

    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  public get remaining(): number {
    return this.data.length - this.position;
  }

  private claim(size: number): number {
    bounded(size);

    if (size > this.remaining) throw new Error("APSE truncated binary input");

    const offset = this.position;
    this.position += size;

    return offset;
  }

  public u8(): number {
    return this.view.getUint8(this.claim(1));
  }

  public u16(): number {
    return this.view.getUint16(this.claim(2), true);
  }

  public u32(): number {
    return this.view.getUint32(this.claim(4), true);
  }

  public f64(): number {
    const value = this.view.getFloat64(this.claim(8), true);

    if (!Number.isFinite(value)) throw new Error("APSE nonfinite number");

    return value;
  }

  public bytes(size: number): Uint8Array {
    const offset = this.claim(size);
    return this.data.subarray(offset, offset + size);
  }

  public varint(max = Number.MAX_SAFE_INTEGER): number {
    let value = 0,
      scale = 1;

    for (let i = 0; i < 8; i++) {
      const byte = this.u8();

      value += (byte & 127) * scale;
      bounded(value, max);

      if (byte < 128) {
        if (i && byte === 0) throw new Error("APSE noncanonical varint");
        return value;
      }

      scale *= 128;
    }

    throw new Error("APSE overflowing varint");
  }

  public string(): string {
    const encoding = this.u8();

    if (encoding === 0) {
      const bytes = this.bytes(this.varint(this.remaining));
      profile("stringConversions");
      profile("stringConversionBytes", bytes.length);
      return utf8.decode(bytes);
    }
    if (encoding !== 1) throw new Error("Invalid APSE string encoding");

    const size = this.varint(Math.floor(this.remaining / 2));
    const chunks: string[] = [];

    for (let offset = 0; offset < size; offset += 4096) {
      const units: number[] = [];
      for (let i = offset; i < Math.min(offset + 4096, size); i++) units.push(this.u16());
      chunks.push(String.fromCharCode(...units));
    }

    const value = chunks.join("");

    if (!loneSurrogate.test(value)) throw new Error("Noncanonical APSE string encoding");

    return value;
  }

  public end(): void {
    if (this.remaining) throw new Error("APSE trailing binary bytes");
  }
}

export function varintSize(value: number): number {
  bounded(value, Number.MAX_SAFE_INTEGER);

  let size = 1;

  while (value >= 128) {
    size++;
    value = Math.floor(value / 128);
  }

  return size;
}

export function stringSize(value: string): number {
  const size = loneSurrogate.test(value) ? value.length * 2 : Buffer.byteLength(value);
  return bounded(1 + varintSize(loneSurrogate.test(value) ? value.length : size) + size);
}

export type BinaryFamily =
  | "DBM1"
  | "DBP1"
  | "DBH1"
  | "DBC1"
  | "DBS1"
  | "DBL1"
  | "DBE1"
  | "DBO1"
  | "DBI1"
  | "DBQ1"
  | "DBT1"
  | "DBX1";

export function frame(identity: BinaryFamily, payload: Uint8Array): Uint8Array {
  const writer = new BinaryWriter(bounded(payload.length + 48));

  writer.bytes(Buffer.from(identity, "ascii"));
  writer.u16(1);
  writer.u16(0);
  writer.u32(payload.length + 48);
  writer.u32(payload.length);
  writer.bytes(payload);
  writer.appendDigest();

  return writer.finish();
}

export function unframe(identity: BinaryFamily, bytes: Uint8Array): Uint8Array {
  const reader = new BinaryReader(bytes);

  if (
    !Buffer.from(reader.bytes(4)).equals(Buffer.from(identity, "ascii")) ||
    reader.u16() !== 1 ||
    reader.u16() !== 0 ||
    reader.u32() !== bytes.length
  )
    throw new Error("Invalid APSE family header");

  const length = reader.u32();

  if (length !== reader.remaining - 32) throw new Error("Invalid APSE payload length");

  const payload = reader.bytes(length);

  authenticate(bytes.subarray(0, bytes.length - 32), reader.bytes(32));

  reader.end();

  return payload;
}
