import { types } from "node:util";
export type PrimaryKeyType = "string" | "number" | "date";
export type PrimaryKeyValue = string | number | Date;

export class PrimaryKeyCodec {
  public static normalize(type: PrimaryKeyType, value: unknown): PrimaryKeyValue {
    switch (type) {
      case "string":
        if (
          typeof value !== "string" ||
          !value.length ||
          Buffer.byteLength(value) > 256 ||
          Buffer.from(value).toString("utf8") !== value
        )
          throw new TypeError("Primary key must be a nonempty UTF-8 string of at most 256 bytes");
        return value;

      case "number":
        if (typeof value !== "number" || !Number.isSafeInteger(value))
          throw new TypeError("Numeric primary key must be a safe integer");
        return Object.is(value, -0) ? 0 : value;

      case "date": {
        if (
          !types.isDate(value) ||
          types.isProxy(value) ||
          Object.getPrototypeOf(value) !== Date.prototype ||
          Reflect.ownKeys(value).length ||
          !Number.isFinite(Date.prototype.getTime.call(value))
        )
          throw new TypeError("Date primary key must be a valid Date");

        return new Date(Date.prototype.getTime.call(value));
      }

      default:
        throw new TypeError("Unsupported primary key type");
    }
  }

  public static fromStored(type: PrimaryKeyType, value: unknown): PrimaryKeyValue {
    if (type === "date" && typeof value === "string") {
      const date = this.normalize("date", new Date(value)) as Date;

      if (date.toISOString() !== value)
        throw new TypeError("Date primary key requires a canonical UTC timestamp");

      return date;
    }

    return this.normalize(type, value);
  }

  public static encode(type: PrimaryKeyType, value: unknown): string {
    const normalized = this.normalize(type, value);

    if (typeof normalized === "string") return `s${Buffer.from(normalized).toString("hex")}`;

    const integer = typeof normalized === "number" ? normalized : normalized.getTime();

    return `${type === "date" ? "d" : "n"}${(BigInt(integer) + (1n << 63n)).toString(16).padStart(16, "0")}`;
  }

  public static decode(type: PrimaryKeyType, encoded: string): PrimaryKeyValue {
    let value: PrimaryKeyValue;

    if (type === "string") {
      if (!/^s(?:[0-9a-f]{2})+$/.test(encoded))
        throw new TypeError("Invalid encoded string primary key");

      value = Buffer.from(encoded.slice(1), "hex").toString("utf8");
    } else {
      if (!new RegExp(`^${type === "date" ? "d" : "n"}[0-9a-f]{16}$`).test(encoded))
        throw new TypeError("Invalid encoded primary key");

      const integer = BigInt(`0x${encoded.slice(1)}`) - (1n << 63n);

      if (integer < BigInt(Number.MIN_SAFE_INTEGER) || integer > BigInt(Number.MAX_SAFE_INTEGER))
        throw new TypeError("Encoded primary key exceeds safe integer range");

      value = type === "date" ? new Date(Number(integer)) : Number(integer);
    }

    const normalized = this.normalize(type, value);

    if (this.encode(type, normalized) !== encoded)
      throw new TypeError("Noncanonical encoded primary key");

    return normalized;
  }

  public static compare(type: PrimaryKeyType, left: unknown, right: unknown): number {
    const a = this.encode(type, left),
      b = this.encode(type, right);

    return a < b ? -1 : a > b ? 1 : 0;
  }
}

export function primaryIdentity(value: PrimaryKeyValue): string {
  return PrimaryKeyCodec.encode(
    value instanceof Date ? "date" : typeof value === "number" ? "number" : "string",
    value,
  );
}
export function decodePrimaryIdentity(encoded: string): PrimaryKeyValue {
  const type =
    encoded[0] === "s"
      ? "string"
      : encoded[0] === "n"
        ? "number"
        : encoded[0] === "d"
          ? "date"
          : undefined;

  if (!type) throw new Error("Invalid primary identifier");

  return PrimaryKeyCodec.decode(type, encoded);
}
