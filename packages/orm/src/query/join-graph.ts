import { primaryIdentity, type LogicalJoin, type QueryRow } from "@duraxis/core";
import { EntityMapper } from "../mapping/entity-mapper.js";
import type { EntityClass, EntityMetadata, RelationMetadata } from "../metadata/entity-metadata.js";
import type { MetadataRegistry } from "../metadata/metadata-registry.js";
import { QueryMapper } from "./query-mapper.js";

interface Edge {
  readonly alias: string;
  readonly source: string;
  readonly metadata: EntityMetadata;
  readonly relation?: RelationMetadata;
  readonly selected: boolean;
}

export class JoinGraph {
  public constructor(
    readonly root: EntityMetadata,
    readonly registry: MetadataRegistry,
    readonly rootAlias: string,
    readonly edges: readonly Edge[] = [],
    readonly joins: readonly LogicalJoin[] = [],
  ) {}

  public metadata(alias: string): EntityMetadata {
    const metadata =
      alias === this.rootAlias
        ? this.root
        : this.edges.find((edge) => edge.alias === alias)?.metadata;

    if (!metadata) throw new Error(`Unknown query alias: ${alias}`);

    return metadata;
  }

  public field(path: string): string {
    const dot = path.indexOf(".");

    if (dot < 0) return new QueryMapper(this.root).field(path);

    const alias = path.slice(0, dot),
      field = new QueryMapper(this.metadata(alias)).field(path.slice(dot + 1));

    return alias === this.rootAlias ? field : `${alias}.${field}`;
  }

  public comparison(path: string, operator: string, value: unknown) {
    const dot = path.indexOf(".");
    const alias = dot < 0 ? this.rootAlias : path.slice(0, dot);

    const predicate = new QueryMapper(this.metadata(alias)).comparison(
      dot < 0 ? path : path.slice(dot + 1),
      operator,
      value,
    );

    if (!("field" in predicate)) throw new Error("Expected scalar comparison");

    return { ...predicate, field: this.field(path) };
  }

  public relation(
    path: string,
    alias: string,
    type: LogicalJoin["type"],
    selected: boolean,
  ): JoinGraph {
    const [source, property, extra] = path.split(".");

    if (!source || !property || extra) throw new Error("Join paths must be alias.relationship");

    this.assertAlias(alias);

    const metadata = this.metadata(source),
      relation = metadata.relationForProperty(property);

    if (!relation) throw new Error(`Unknown relationship: ${path}`);

    const target = this.registry.get(relation.target);
    const joins: LogicalJoin[] = [];

    if (relation.kind === "many-to-many") {
      const table = relation.joinTable!;
      const junctionAlias = `junction${this.joins.length}`;

      this.assertAlias(junctionAlias);

      if (junctionAlias === alias) throw new Error("Alias collides with generated junction alias");

      joins.push({
        type,
        source,
        alias: junctionAlias,
        collection: table.name,
        keys: [{ source: "$id", target: relation.owner ? table.ownerField : table.inverseField }],
      });

      joins.push({
        type,
        source: junctionAlias,
        alias,
        collection: target.collection,
        keys: [{ source: relation.owner ? table.inverseField : table.ownerField, target: "$id" }],
      });
    } else if (
      relation.kind === "many-to-one" ||
      (relation.kind === "one-to-one" && relation.owner)
    ) {
      joins.push({
        type,
        source,
        alias,
        collection: target.collection,
        keys: [{ source: relation.foreignKeyField!, target: "$id" }],
      });
    } else {
      const inverse = target.relationForProperty(relation.inverseProperty!);

      if (!inverse?.foreignKeyField) throw new Error(`Relationship has no owning inverse: ${path}`);

      joins.push({
        type,
        source,
        alias,
        collection: target.collection,
        keys: [{ source: "$id", target: inverse.foreignKeyField }],
      });
    }

    return new JoinGraph(
      this.root,
      this.registry,
      this.rootAlias,
      [...this.edges, { alias, source, metadata: target, relation, selected }],
      [...this.joins, ...joins],
    );
  }

  public explicit(
    entity: EntityClass,
    alias: string,
    input: string | readonly { readonly source: string; readonly target: string }[],
    targetProperty: string | undefined,
    type: LogicalJoin["type"],
  ): JoinGraph {
    this.assertAlias(alias);

    const pairs = typeof input === "string" ? [{ source: input, target: targetProperty! }] : input;

    if (!pairs?.length) throw new Error("Explicit join requires equality keys");

    const sourcePath = pairs[0]!.source;
    const dot = sourcePath.indexOf(".");

    if (dot < 1) throw new Error("Explicit join source must be alias.property");

    const source = sourcePath.slice(0, dot),
      metadata = this.registry.get(entity);

    const keys = pairs.map((pair) => {
      if (!pair.source.startsWith(`${source}.`))
        throw new Error("Composite join keys must share one source alias");

      return {
        source: new QueryMapper(this.metadata(source)).field(pair.source.slice(dot + 1)),
        target: new QueryMapper(metadata).field(pair.target),
      };
    });

    return new JoinGraph(
      this.root,
      this.registry,
      this.rootAlias,
      [...this.edges, { alias, source, metadata, selected: false }],
      [...this.joins, { type, source, alias, collection: metadata.collection, keys }],
    );
  }

  private assertAlias(alias: string): void {
    if (
      alias === this.rootAlias ||
      this.joins.some((join) => join.alias === alias) ||
      !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(alias)
    )
      throw new Error(`Invalid or duplicate alias: ${alias}`);
  }

  public hydrate<TEntity extends object>(
    rows: readonly QueryRow[],
    hydrateRoot: (row: QueryRow) => TEntity,
    projection?: readonly string[],
  ): readonly TEntity[] {
    const entities = new Map<string, object>();
    const memberships = new WeakMap<object, Map<string, Set<object>>>();

    const key = (metadata: EntityMetadata, row: QueryRow) =>
      `${metadata.collection}/${primaryIdentity(row.id)}`;

    const roots = rows.map((row) => {
      const entity = hydrateRoot(row);
      entities.set(key(this.root, row), entity);
      return entity;
    });

    const entityFor = (metadata: EntityMetadata, row: QueryRow, alias?: string) => {
      const identity = key(metadata, row);

      let entity = entities.get(identity);

      if (!entity) {
        const fields = alias
          ? projection
              ?.filter((field) => field.startsWith(`${alias}.`))
              .map((field) => field.slice(alias.length + 1))
          : undefined;

        const document = fields?.length
          ? Object.fromEntries(
              fields
                .filter((field) => Object.hasOwn(row.document, field))
                .map((field) => [field, row.document[field]]),
            )
          : row.document;

        entity = new EntityMapper(metadata).hydrate(row.id, document);

        entities.set(identity, entity);
      }

      return entity;
    };

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;

      for (const bindings of row.matches ?? [row.bindings ?? {}]) {
        for (const edge of this.edges) {
          if (!edge.selected || !edge.relation) continue;

          const sourceRow = edge.source === this.rootAlias ? row : bindings[edge.source];

          if (!sourceRow) continue;

          const source = entityFor(this.metadata(edge.source), sourceRow, edge.source);
          const targetRow = bindings[edge.alias];

          const target = targetRow ? entityFor(edge.metadata, targetRow, edge.alias) : null;
          const property = edge.relation.property;

          const many =
            edge.relation.kind === "one-to-many" || edge.relation.kind === "many-to-many";

          const record = source as Record<string, unknown>;
          if (many) {
            let collection = record[property] as object[] | undefined;

            if (!collection)
              Object.defineProperty(source, property, {
                value: (collection = []),
                enumerable: true,
                writable: true,
                configurable: true,
              });

            let properties = memberships.get(source);

            if (!properties) memberships.set(source, (properties = new Map()));

            let seen = properties.get(property);

            if (!seen) properties.set(property, (seen = new Set(collection)));
            if (target && !seen.has(target)) {
              seen.add(target);
              collection.push(target);
            }
          } else
            Object.defineProperty(source, property, {
              value: target,
              enumerable: true,
              writable: true,
              configurable: true,
            });
        }
      }
    }

    return roots;
  }
}
