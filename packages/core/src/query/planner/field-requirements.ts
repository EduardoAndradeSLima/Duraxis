import { primaryColumn, type CollectionDefinition } from "../../catalog/collection-schema-model.js";
import type { LogicalQuery, QueryPredicate } from "../model/query.js";

export interface FieldRequirements {
  readonly collection: string;
  readonly alias: string;
  readonly projection: readonly string[];
  readonly predicates: readonly string[];
  readonly ordering: readonly string[];
  readonly joinKeys: readonly string[];
  readonly grouping: readonly string[];
  readonly aggregates: readonly string[];
  readonly fields: readonly string[];
  readonly requiresFullDocument: boolean;
}

export function fieldRequirements(
  query: LogicalQuery,
  catalog: ReadonlyMap<string, CollectionDefinition>,
): readonly FieldRequirements[] {
  const root = query.alias ?? query.collection;

  const sources = [
    { alias: root, collection: query.collection },
    ...(query.joins ?? []).map((j) => ({ alias: j.alias, collection: j.collection })),
  ];

  return Object.freeze(
    sources.map(({ alias, collection }) => {
      const projection = new Set<string>(),
        predicates = new Set<string>(),
        ordering = new Set<string>(),
        joinKeys = new Set<string>(),
        grouping = new Set<string>(),
        aggregates = new Set<string>();

      const local = (field: string): string | undefined =>
        field.startsWith(`${alias}.`)
          ? field.slice(alias.length + 1)
          : !field.includes(".") && alias === root
            ? field
            : undefined;

      const add = (set: Set<string>, field: string) => {
        const name = local(field);
        if (name && name !== "*") set.add(name);
      };

      const visit = (predicate: QueryPredicate | undefined, target?: string): void => {
        if (!predicate) return;

        if (predicate.type === "and" || predicate.type === "or")
          predicate.predicates.forEach((p) => visit(p, target));
        else if (predicate.type === "not") visit(predicate.predicate, target);
        else add(predicates, target ? `${target}.${predicate.field}` : predicate.field);
      };

      visit(query.where);

      for (const field of query.projection ?? []) add(projection, field);

      for (const item of query.relational?.select ?? [])
        add(item.type === "aggregate" ? aggregates : projection, item.field);

      for (const field of query.relational?.groupBy ?? []) add(grouping, field);

      for (const item of query.orderBy ?? []) {
        const selection = query.relational?.select.find((s) => s.alias === item.field);

        if (selection) add(ordering, selection.field);
        else if (!query.relational) add(ordering, item.field);
      }

      for (const join of query.joins ?? []) {
        visit(join.on, join.alias);

        for (const key of join.keys) {
          add(joinKeys, `${join.source}.${key.source}`);
          add(joinKeys, `${join.alias}.${key.target}`);
        }
      }

      const schema = catalog.get(collection)!;
      const primary = primaryColumn(schema)[0];

      const fields = [
        ...new Set([
          ...projection,
          ...predicates,
          ...ordering,
          ...joinKeys,
          ...grouping,
          ...aggregates,
        ]),
      ]
        .filter((f) => f !== "$id" && f !== primary)
        .sort();

      const requiresFullDocument = !query.relational && (!query.projection || alias !== root);

      return Object.freeze({
        collection,
        alias,
        projection: [...projection].sort(),
        predicates: [...predicates].sort(),
        ordering: [...ordering].sort(),
        joinKeys: [...joinKeys].sort(),
        grouping: [...grouping].sort(),
        aggregates: [...aggregates].sort(),
        fields: Object.freeze(fields),
        requiresFullDocument,
      });
    }),
  );
}
