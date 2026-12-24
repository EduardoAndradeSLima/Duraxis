import { IndexRequiredError } from "../planner/access-policy.js";
import {
  covering,
  coveredPredicate,
  rowCoverage,
  requiredFieldsForAlias,
} from "../planner/relational-planning.js";
import {
  fieldDefinition,
  indexFields,
  primaryColumn,
  isValidSchemaName,
  type CollectionDefinition,
  type FieldDefinition,
} from "../../catalog/collection-schema-model.js";
import type { LogicalQuery, QueryPredicate } from "./query.js";
import type { PhysicalJoin } from "../planner/physical-plan.js";

export function joinSchema(
  query: LogicalQuery,
  catalog: ReadonlyMap<string, CollectionDefinition>,
): CollectionDefinition {
  const root = catalog.get(query.collection)!;

  if (!query.joins?.length) return root;

  const fields: Record<string, FieldDefinition> = { ...root.fields };

  for (const [alias, collection] of [
    [query.alias ?? query.collection, query.collection],
    ...query.joins.map((j) => [j.alias, j.collection]),
  ] as const) {
    const schema = catalog.get(collection!);

    if (!schema) throw new Error(`Unknown join collection: ${collection}`);

    for (const [name, definition] of Object.entries(schema.fields ?? {}))
      fields[`${alias}.${name}`] = { ...definition, primary: false, nullable: true };

    fields[`${alias}.$id`] = { ...fieldDefinition(schema, "$id")!, primary: false, nullable: true };
  }

  return { ...root, fields };
}

export function planJoins(
  query: LogicalQuery,
  catalog: ReadonlyMap<string, CollectionDefinition>,
): readonly PhysicalJoin[] {
  if (!query.joins?.length) return [];

  if (query.lock) throw new Error("Joined queries do not support pessimistic locking");

  if (query.joins.length > 32) throw new Error("Join stage limit exceeded");

  const batchSize = query.joinBatchSize ?? 64;
  const cacheEntries = query.joinCacheEntries ?? 256;

  if (!Number.isSafeInteger(cacheEntries) || cacheEntries < 0 || cacheEntries > 4096)
    throw new Error("Invalid join cache size");

  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 4096)
    throw new Error("Invalid join batch size");

  const rootAlias = query.alias ?? query.collection;

  if (!isValidSchemaName(rootAlias)) throw new Error("Invalid root alias");

  const aliases = new Map([[rootAlias, query.collection]]);

  return query.joins.map((join) => {
    if (
      !["inner", "left"].includes(join.type) ||
      !isValidSchemaName(join.alias) ||
      aliases.has(join.alias)
    )
      throw new Error("Invalid or duplicate join alias");

    const source = catalog.get(aliases.get(join.source) ?? "");
    const target = catalog.get(join.collection);

    if (!source || !target) throw new Error("Join references an unknown source or target");
    if (!join.keys.length || join.keys.length > 16) throw new Error("Join requires equality keys");

    const targets = new Set<string>();

    for (const key of join.keys) {
      const a = fieldDefinition(source, key.source),
        b = fieldDefinition(target, key.target);

      if (a?.encrypted || b?.encrypted)
        throw new Error("Encrypted fields cannot be used as join keys");
      if (!a || !b || a.type !== b.type || a.type === "json" || targets.has(key.target))
        throw new Error("Invalid or incompatible join keys");
      targets.add(key.target);
    }

    const pushed = join.type === "inner" ? targetPredicate(query.where, join.alias) : undefined;
    const on =
      pushed && join.on
        ? { type: "and" as const, predicates: [join.on, pushed] }
        : (pushed ?? join.on);

    const primary =
      join.keys.length === 1 && fieldDefinition(target, join.keys[0]!.target)?.primary;

    const candidates = primary
      ? []
      : target.indexes.filter((index) => {
          const fields = indexFields(index).slice(0, join.keys.length);

          return (
            fields.length === join.keys.length && fields.every((part) => targets.has(part.field))
          );
        });

    const required = query.relational ? requiredFieldsForAlias(query, join.alias) : undefined;
    const present = join.keys.map((key) => key.target);
    const accessQuery: LogicalQuery = { collection: join.collection, where: on };
    const complete = (name: string) => rowCoverage(accessQuery, target, name, present);
    const covered = (name?: string) =>
      required !== undefined && covering(accessQuery, target, name, required, present);
    const index = query.relational
      ? (candidates.find((candidate) => complete(candidate.name) && covered(candidate.name)) ??
        candidates.find((candidate) => complete(candidate.name)) ??
        candidates[0])
      : candidates[0];
    const scanFallback = !!query.relational && !!index && !complete(index.name);
    const indexOnly = !!query.relational && !scanFallback && covered(index?.name);
    const available = new Set([
      "$id",
      primaryColumn(target)[0],
      ...(index ? indexFields(index).map((part) => part.field) : []),
    ]);
    const indexPredicate =
      query.relational && !indexOnly && !scanFallback ? coveredPredicate(on, available) : undefined;

    if (scanFallback && query.accessPolicy === "require-index")
      throw new IndexRequiredError(join.collection, "sparse join index requires document fallback");

    if (!primary && !index)
      throw new Error(`Join requires an indexed target prefix: ${join.collection}`);

    const keys = index
      ? indexFields(index)
          .slice(0, join.keys.length)
          .map((part) => join.keys.find((key) => key.target === part.field)!)
      : join.keys;

    aliases.set(join.alias, join.collection);

    return {
      ...join,
      ...(query.relational
        ? { indexOnly, scanFallback, ...(indexPredicate ? { indexPredicate } : {}) }
        : {}),
      ...(on ? { on } : {}),
      keys,
      strategy: "batched-index-join",
      sourceCollection: source.name,
      index: index?.name ?? "$primary",
      batchSize,
      cacheEntries,
    };
  });
}

function targetPredicate(
  predicate: QueryPredicate | undefined,
  alias: string,
): QueryPredicate | undefined {
  if (!predicate) return undefined;

  if (predicate.type === "and") {
    const predicates = predicate.predicates
      .map((p) => targetPredicate(p, alias))
      .filter((p): p is QueryPredicate => p !== undefined);

    return predicates.length
      ? predicates.length === 1
        ? predicates[0]
        : { type: "and", predicates }
      : undefined;
  }

  if (predicate.type === "or" || predicate.type === "not") return undefined;
  if (!predicate.field.startsWith(`${alias}.`)) return undefined;

  return { ...predicate, field: predicate.field.slice(alias.length + 1) };
}

export function drivingPredicate(
  predicate: QueryPredicate | undefined,
  alias?: string,
): QueryPredicate | undefined {
  if (!predicate) return undefined;

  if (predicate.type === "and") {
    const predicates = predicate.predicates
      .map((p) => drivingPredicate(p, alias))
      .filter((p): p is QueryPredicate => p !== undefined);

    return predicates.length
      ? predicates.length === 1
        ? predicates[0]
        : { type: "and", predicates }
      : undefined;
  }

  if (predicate.type === "or") {
    const predicates = predicate.predicates.map((p) => drivingPredicate(p, alias));
    if (predicates.some((p) => !p)) return undefined;
    return { type: "or", predicates: predicates as QueryPredicate[] };
  }

  if (predicate.type === "not") {
    const local = (p: QueryPredicate): boolean =>
      p.type === "and" || p.type === "or"
        ? p.predicates.every(local)
        : p.type === "not"
          ? local(p.predicate)
          : !p.field.includes(".") || (!!alias && p.field.startsWith(`${alias}.`));

    return !local(predicate.predicate)
      ? undefined
      : { type: "not", predicate: drivingPredicate(predicate.predicate, alias)! };
  }

  if (!predicate.field.includes(".")) return predicate;

  return alias && predicate.field.startsWith(`${alias}.`)
    ? { ...predicate, field: predicate.field.slice(alias.length + 1) }
    : undefined;
}
