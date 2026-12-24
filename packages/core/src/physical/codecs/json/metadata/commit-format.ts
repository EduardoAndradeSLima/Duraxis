import type { CommitRecord } from "../../../../commit/metadata-models.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function encodeCommitRecord(record: CommitRecord): Uint8Array {
  if (record.format !== 1) throw new Error("Unsupported commit format");

  return encoder.encode(
    JSON.stringify({
      identity: "duraxis.stable.commit",
      format: 1,
      transactionId: record.transactionId,
      previous: record.previous,
    }),
  );
}

export function decodeCommitRecord(bytes: Uint8Array): CommitRecord {
  if (bytes.byteLength > 2048) throw new Error("Commit record too large");

  const value: unknown = JSON.parse(decoder.decode(bytes));

  if (typeof value != "object" || value == null || Array.isArray(value))
    throw new Error("Invalid commit record");

  const record = value as Record<string, unknown>;

  if (
    Object.keys(record).sort().join() != "format,identity,previous,transactionId" ||
    record.identity !== "duraxis.stable.commit" ||
    record.format != 1 ||
    typeof record.transactionId != "string" ||
    (record.previous != null && typeof record.previous != "string")
  )
    throw new Error("Invalid commit record");

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      record.transactionId,
    )
  )
    throw new Error("Invalid commit transaction ID");

  return record as unknown as CommitRecord;
}
