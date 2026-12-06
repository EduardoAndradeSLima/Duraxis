import { createHash } from "node:crypto";
import {
  normalizeCollection,
  validateCollectionList,
  validateJsonValue,
  DEFAULT_RESOURCE_LIMITS,
  type CollectionDefinition,
} from "@duraxis/core";

type Frame = { value: Record<string, unknown>; keys: string[]; offset: number; array: boolean };

export function canonicalJSON(value: unknown): string {
  validateJsonValue(value, {
    ...DEFAULT_RESOURCE_LIMITS,
    maxTransactionWorkingBytes: Number.MAX_SAFE_INTEGER,
    maxDocumentDepth: Number.MAX_SAFE_INTEGER,
  });

  const chunks: string[] = [];

  const stack: Frame[] = [];

  let current: unknown = value;

  for (;;) {
    if (current && typeof current === "object") {
      const array = Array.isArray(current);

      chunks.push(array ? "[" : "{");

      const keys = Object.keys(current);

      stack.push({
        value: current as Record<string, unknown>,
        keys: array ? keys : keys.sort(),
        offset: 0,
        array,
      });
    } else chunks.push(JSON.stringify(current));

    while (stack.length) {
      const frame = stack[stack.length - 1]!;

      if (frame.offset === frame.keys.length) {
        chunks.push(frame.array ? "]" : "}");
        stack.pop();
        continue;
      }

      if (frame.offset) chunks.push(",");

      const key = frame.keys[frame.offset++]!;

      if (!frame.array) chunks.push(JSON.stringify(key), ":");

      current = frame.value[key];

      break;
    }

    if (!stack.length) break;
  }

  return chunks.join("");
}

export function checksum(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

export function canonicalSchema(
  collections: readonly CollectionDefinition[],
): readonly CollectionDefinition[] {
  validateCollectionList(collections);

  const names = new Set<string>();

  return collections
    .map((definition) => {
      const schema = normalizeCollection(definition);
      if (names.has(schema.name)) throw new Error(`Duplicate collection: ${definition.name}`);

      names.add(schema.name);

      return {
        ...schema,
        indexes: [...schema.indexes].sort((a, b) =>
          a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
        ),
        ...(schema.foreignKeys
          ? {
              foreignKeys: [...schema.foreignKeys].sort((a, b) =>
                a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
              ),
            }
          : {}),
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function schemaHash(collections: readonly CollectionDefinition[]): string {
  return checksum(canonicalJSON(canonicalSchema(collections)));
}

export interface SchemaSnapshot {
  readonly identity: "duraxis.stable.schema";
  readonly formatVersion: 1;
  readonly migrationId: string | null;
  readonly parentMigrationId: string | null;
  readonly schemaHash: string;
  readonly collections: readonly CollectionDefinition[];
}

export function createSnapshot(
  migrationId: string | null,
  parentMigrationId: string | null,
  collections: readonly CollectionDefinition[],
): SchemaSnapshot {
  const normalized = canonicalSchema(collections);

  return {
    identity: "duraxis.stable.schema",
    formatVersion: 1,
    migrationId,
    parentMigrationId,
    schemaHash: schemaHash(normalized),
    collections: normalized,
  };
}

export function validateSnapshot(snapshot: SchemaSnapshot): void {
  if (
    !snapshot ||
    snapshot.identity !== "duraxis.stable.schema" ||
    snapshot.formatVersion !== 1 ||
    !Array.isArray(snapshot.collections) ||
    snapshot.schemaHash !== schemaHash(snapshot.collections)
  )
    throw new Error("Invalid or incompatible schema snapshot");

  const catalog = new Map(snapshot.collections.map((schema) => [schema.name, schema]));

  for (const schema of snapshot.collections)
    for (const key of schema.foreignKeys ?? [])
      if (!catalog.has(key.references.collection))
        throw new Error("Snapshot foreign key references an unmanaged collection");

  if (snapshot.migrationId === null && snapshot.parentMigrationId !== null)
    throw new Error("Invalid baseline parent");

  if (snapshot.migrationId !== null) validateMigrationId(snapshot.migrationId);
  if (snapshot.parentMigrationId !== null) validateMigrationId(snapshot.parentMigrationId);
}

export function validateMigrationId(id: string): void {
  if (typeof id != "string" || !/^\d{17}_[a-z0-9]+(?:_[a-z0-9]+)*$/.test(id))
    throw new Error(`Invalid migration ID: ${id}`);
}
