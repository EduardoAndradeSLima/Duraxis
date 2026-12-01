import { types } from "node:util";
import { type PrimaryKeyValue, type DocumentRecord } from "@duraxis/core";
import { InvalidColumnError } from "../errors/index.js";
import type { EntityMetadata } from "../metadata/entity-metadata.js";
import { EntityHydrator } from "./entity-hydrator.js";
import { ValueTransformer } from "./value-transformer.js";

export interface SerializedEntity {
  readonly document: DocumentRecord;
}

export class EntityMapper<TEntity extends object> {
  readonly #transformer = new ValueTransformer();
  readonly #hydrator: EntityHydrator<TEntity>;

  public constructor(public readonly metadata: EntityMetadata<TEntity>) {
    this.#hydrator = new EntityHydrator(metadata, this.#transformer);
  }

  public create(data: Partial<TEntity>): TEntity {
    return this.#hydrator.create(data);
  }

  public serialize(entity: Partial<TEntity>): SerializedEntity {
    if (types.isProxy(entity)) throw new InvalidColumnError("Entity proxies are not supported");

    const document: DocumentRecord = Object.create(null);

    for (const column of this.metadata.columns) {
      const descriptor = Object.getOwnPropertyDescriptor(entity, column.property);
      if (descriptor && !("value" in descriptor))
        throw new InvalidColumnError("Column accessors are not supported");

      if (descriptor && descriptor.value !== undefined)
        document[column.field] = this.#transformer.toDocument(column, descriptor.value);
    }

    return { document };
  }

  public hydrate(id: PrimaryKeyValue, document: DocumentRecord): TEntity {
    return this.#hydrator.hydrate(id, document);
  }
}
