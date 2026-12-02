// Benchmark-only snapshot of RelationLoader at 1c7f2c3dd7d94bdcd1dabe3d33e9ad70c43550c8.
// Runs against the current Core; this is not a historical binary comparison.
import { primaryIdentity, PrimaryKeyCodec } from "../packages/core/dist/index.js";
import { EntityMapper } from "../packages/orm/dist/index.js";
const BATCH_SIZE = 64;
const MAX_DEPTH = 8;
const MAX_RELATED_ENTITIES = 100_000;
export class RelationLoader {
  metadata;
  runtime;
  constructor(metadata, runtime) {
    this.metadata = metadata;
    this.runtime = runtime;
  }
  async load(entities, requested, signal) {
    if (!requested || entities.length == 0) return entities;
    const state = {
      loaded: 0,
      budget: this.runtime.database.createMaterializationBudget(),
    };
    try {
      for (const entity of entities) state.budget.add(entity);
      await this.loadLevel(this.metadata, entities, requested, signal, 0, new Set(), state);
      return entities;
    } finally {
      state.budget.close();
    }
  }
  async loadLevel(metadata, entities, requested, signal, depth, path, state) {
    if (depth >= MAX_DEPTH) throw new Error(`Relation depth exceeds ${MAX_DEPTH}`);
    for (const [property, nested] of Object.entries(requested)) {
      if (!nested) continue;
      signal?.throwIfAborted();
      const relation = metadata.relationForProperty(property);
      if (!relation) throw new Error(`Unknown relation: ${metadata.collection}.${property}`);
      const edge = `${metadata.collection}.${property}`;
      if (path.has(edge)) continue;
      const related = await this.loadRelation(metadata, entities, relation, signal);
      state.loaded += related.length;
      for (const entity of related) state.budget.add(entity);
      if (state.loaded > MAX_RELATED_ENTITIES)
        throw new Error("Related entity expansion limit exceeded");
      if (nested !== true && related.length) {
        const target = this.runtime.registry.get(relation.target);
        await this.loadLevel(
          target,
          related,
          nested,
          signal,
          depth + 1,
          new Set([...path, edge]),
          state,
        );
      }
    }
  }
  async loadRelation(metadata, entities, relation, signal) {
    const target = this.runtime.registry.get(relation.target);
    const targetMapper = new EntityMapper(target);
    const related = new Map();
    if (relation.kind == "many-to-one" || (relation.kind == "one-to-one" && relation.owner)) {
      const ids = this.values(entities, relation.foreignKeyProperty);
      for (const row of await this.byIds(target.collection, ids, signal))
        related.set(primaryIdentity(row.id), targetMapper.hydrate(row.id, row.document));
      for (const entity of entities) {
        const id = this.value(entity, relation.foreignKeyProperty);
        this.define(
          entity,
          relation.property,
          id != null ? (related.get(primaryIdentity(id)) ?? null) : null,
        );
      }
      return [...related.values()];
    }
    if (relation.kind == "one-to-many" || relation.kind == "one-to-one") {
      const inverse = target.relationForProperty(relation.inverseProperty);
      if (!inverse?.foreignKeyField)
        throw new Error(
          `Relation ${metadata.collection}.${relation.property} has no owning inverse`,
        );
      const ownerIds = this.values(entities, metadata.primaryKey);
      const rows = await this.queryBatches(
        target.collection,
        inverse.foreignKeyField,
        ownerIds,
        signal,
      );
      const groups = new Map();
      for (const row of rows) {
        const entity = targetMapper.hydrate(row.id, row.document);
        related.set(primaryIdentity(row.id), entity);
        const owner = row.document[inverse.foreignKeyField];
        if (owner != null) {
          const key = primaryIdentity(
            PrimaryKeyCodec.fromStored(metadata.columnForProperty(metadata.primaryKey).type, owner),
          );
          groups.set(key, [...(groups.get(key) ?? []), entity]);
        }
      }
      for (const entity of entities) {
        const id = this.value(entity, metadata.primaryKey);
        const matches = id != null ? (groups.get(primaryIdentity(id)) ?? []) : [];
        this.define(
          entity,
          relation.property,
          relation.kind == "one-to-many" ? matches : (matches[0] ?? null),
        );
      }
      return [...related.values()];
    }
    const join = relation.joinTable;
    const localField = relation.owner ? join.ownerField : join.inverseField;
    const remoteField = relation.owner ? join.inverseField : join.ownerField;
    const ownerIds = this.values(entities, metadata.primaryKey);
    const junctions = await this.queryBatches(join.name, localField, ownerIds, signal);
    const remoteIds = new Set();
    for (const row of junctions) {
      const id = row.document[remoteField];
      if (id != null)
        remoteIds.add(
          PrimaryKeyCodec.fromStored(target.columnForProperty(target.primaryKey).type, id),
        );
    }
    for (const row of await this.byIds(target.collection, remoteIds, signal))
      related.set(primaryIdentity(row.id), targetMapper.hydrate(row.id, row.document));
    const groups = new Map();
    for (const row of junctions) {
      const local = row.document[localField];
      const remote = row.document[remoteField];
      const remoteKey =
        remote == null
          ? undefined
          : primaryIdentity(
              PrimaryKeyCodec.fromStored(target.columnForProperty(target.primaryKey).type, remote),
            );
      const entity = remoteKey ? related.get(remoteKey) : undefined;
      if (local != null && entity) {
        const key = primaryIdentity(
          PrimaryKeyCodec.fromStored(metadata.columnForProperty(metadata.primaryKey).type, local),
        );
        groups.set(key, [...(groups.get(key) ?? []), entity]);
      }
    }
    for (const entity of entities) {
      const id = this.value(entity, metadata.primaryKey);
      this.define(
        entity,
        relation.property,
        id != null ? (groups.get(primaryIdentity(id)) ?? []) : [],
      );
    }
    return [...related.values()];
  }
  byIds(collection, ids, signal) {
    return this.queryBatches(collection, "$id", ids, signal);
  }
  async queryBatches(collection, field, values, signal) {
    const all = [...values];
    const rows = [];
    const memory = this.runtime.database.createMaterializationBudget();
    try {
      for (let offset = 0; offset < all.length; offset += BATCH_SIZE) {
        signal?.throwIfAborted();
        const batch = all.slice(offset, offset + BATCH_SIZE);
        if (!batch.length) continue;
        const query = {
          collection,
          where: {
            type: "in",
            field,
            values: batch,
          },
        };
        const source = this.runtime.transaction
          ? this.runtime.transaction.query(query, {
              signal,
            })
          : this.runtime.database.query(query, {
              signal,
            });
        for await (const row of source) {
          memory.add(row);
          rows.push(row);
        }
      }
      return rows;
    } finally {
      memory.close();
    }
  }
  values(entities, property) {
    const result = new Set();
    for (const entity of entities) {
      const value = this.value(entity, property);
      if (typeof value == "string" || typeof value == "number" || value instanceof Date)
        result.add(value);
    }
    return result;
  }
  value(entity, property) {
    const descriptor = Object.getOwnPropertyDescriptor(entity, property);
    return descriptor && "value" in descriptor ? descriptor.value : undefined;
  }
  define(entity, property, value) {
    Object.defineProperty(entity, property, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
}
