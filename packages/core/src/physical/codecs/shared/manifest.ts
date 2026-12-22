import type { Manifest } from "../../../commit/metadata-models.js";
import {
  normalizeCollection,
  type CollectionDefinition,
} from "../../../catalog/collection-schema-model.js";

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`Invalid ${name}`);
  return value as Record<string, unknown>;
}

export function decodeManifestSemantic(value: unknown): Manifest {
  const data = object(value, "manifest");
  if (data.catalog instanceof Map && data.indexRoots instanceof Map) return value as Manifest;
  const catalog = object(data.catalog, "manifest catalog"),
    indexRoots = object(data.indexRoots, "manifest index roots");
  const stringMap = (field: string): Map<string, string> | undefined => {
    const entries = data[field];
    if (entries === undefined) return undefined;
    const value = object(entries, `manifest ${field}`);
    if (Object.values(value).some((entry) => typeof entry !== "string"))
      throw new Error(`Invalid manifest ${field}`);
    return new Map(Object.entries(value) as [string, string][]);
  };
  const maintenance = data.physicalMaintenance;
  if (
    maintenance !== undefined &&
    Object.values(object(maintenance, "manifest physicalMaintenance")).some(
      (entry) => typeof entry !== "number" || !Number.isSafeInteger(entry) || entry < 0,
    )
  )
    throw new Error("Invalid manifest physicalMaintenance");
  return {
    format: data.format as 1,
    transactionId: data.transactionId as string,
    commitHead: data.commitHead as string | null,
    primaryRoot: data.primaryRoot as string | null,
    indexRoots: new Map(
      Object.entries(indexRoots).map(([name, root]) => {
        if (root !== null && typeof root !== "string") throw new Error("Invalid index root");
        return [name, root] as [string, string | null];
      }),
    ),
    catalog: new Map(
      Object.entries(catalog).map(([name, schema]) => [
        name,
        normalizeCollection(schema as CollectionDefinition),
      ]),
    ),
    ...(typeof (data.physicalCodecIdentity ?? data.codecIdentity) === "string"
      ? { physicalCodecIdentity: (data.physicalCodecIdentity ?? data.codecIdentity) as string }
      : {}),
    ...(stringMap("physicalLayouts") ? { physicalLayouts: stringMap("physicalLayouts") } : {}),
    ...(stringMap("physicalLineages") ? { physicalLineages: stringMap("physicalLineages") } : {}),
    ...(maintenance
      ? { physicalMaintenance: new Map(Object.entries(maintenance as Record<string, number>)) }
      : {}),
  };
}
