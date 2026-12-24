import type { PersistedStatistics } from "../../../../query/statistics/statistics.types.js";
import { type CollectionDefinition } from "../../../../catalog/collection-schema-model.js";
import { sha256 } from "../../../../integrity/integrity.js";
import { restoreStatisticsEntries } from "../../../../query/statistics/persisted-statistics-validation.js";
import { compactStatistics } from "../../shared/statistics.js";

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

export function encodeStatistics(statistics: readonly PersistedStatistics[]): Uint8Array {
  const payload = {
    identity: "duraxis.query-statistics",
    format: 1,
    entries: compactStatistics(statistics),
  };

  return Buffer.from(
    JSON.stringify({ ...payload, checksum: sha256(Buffer.from(JSON.stringify(payload))) }),
  );
}

export function decodeStatistics(
  bytes: Uint8Array,
  catalog: ReadonlyMap<string, CollectionDefinition>,
): readonly PersistedStatistics[] {
  return restoreStatisticsEntries(decodeStatisticsEntries(bytes), catalog);
}

export function decodeStatisticsEntries(bytes: Uint8Array): readonly unknown[] {
  let parsed: unknown;

  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) return [];
    throw error;
  }

  if (
    !record(parsed) ||
    parsed.identity !== "duraxis.query-statistics" ||
    parsed.format !== 1 ||
    !Array.isArray(parsed.entries) ||
    parsed.entries.length > 1024 ||
    typeof parsed.checksum !== "string" ||
    sha256(
      Buffer.from(
        JSON.stringify({
          identity: parsed.identity,
          format: parsed.format,
          entries: parsed.entries,
        }),
      ),
    ) !== parsed.checksum
  )
    return [];

  return parsed.entries;
}
