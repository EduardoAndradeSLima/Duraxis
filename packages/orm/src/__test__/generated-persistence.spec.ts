import { describe, expect, it, expectTypeOf } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  Column,
  CreateDateColumn,
  DuraxisORM,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  PrimaryColumn,
  ManyToOne,
  OneToMany,
  ManyToMany,
  JoinTable,
  MetadataRegistry,
  type Repository,
  type EntityClass,
} from "../index.js";

@Entity("generated_products")
class Product {
  @PrimaryGeneratedColumn("increment", { name: "product_id" }) id!: number;
  @Column({ type: "string", required: true }) name!: string;
  @Column({ type: "number", required: true }) price!: number;
  @Column({ type: "number", default: 0 }) stock!: number;
  @Column({ type: "boolean", default: true }) active!: boolean;
  @Column({ type: "string", generated: "uuidv7", unique: true, immutable: true })
  reference!: string;
  @Column({ type: "number", generated: "increment", unique: true }) orderNumber!: number;
  @CreateDateColumn({ name: "created_at" }) createdAt!: Date;
  @UpdateDateColumn({ name: "updated_at" }) updatedAt!: Date;
  describe(): string {
    return this.name;
  }
}
@Entity("generated_events")
class Event {
  @CreateDateColumn({ primary: true, name: "event_timestamp" }) timestamp!: Date;
  @Column({ type: "string", required: true }) description!: string;
}
@Entity("typed_parents")
class Parent {
  @PrimaryGeneratedColumn("increment") id!: number;
  @OneToMany(() => Child, (child) => child.parent) children!: Child[];
  @ManyToMany(() => Tag, (tag) => tag.parents)
  @JoinTable({ name: "typed_parent_tags" })
  tags!: Tag[];
}
@Entity("typed_children")
class Child {
  @PrimaryGeneratedColumn("uuid") id!: string;
  @Column({ type: "number", nullable: true }) parentId!: number | null;
  @ManyToOne(() => Parent, { foreignKey: "parentId", onDelete: "SET_NULL" }) parent!: Parent | null;
  @CreateDateColumn() created!: Date;
  @UpdateDateColumn() updated!: Date;
}
@Entity("typed_tags")
class Tag {
  @PrimaryColumn({ type: "date" }) id!: Date;
  @ManyToMany(() => Parent, (parent) => parent.tags) parents!: Parent[];
}
async function setup(entities: readonly EntityClass[] = [Product, Event]) {
  let now = new Date("2026-01-01T00:00:00.000Z");
  const database = new DuraxisDatabase({ storage: new MemoryStorageDriver(), clock: () => now });
  const orm = new DuraxisORM({ database, entities, schema: { mode: "create" } });
  await orm.initialize();
  return {
    database,
    orm,
    tick: () => {
      now = new Date(now.getTime() + 1000);
    },
  };
}
describe("generated partial entity persistence", () => {
  it.for(["segmented", "grouped", "selective"] as const)(
    "saves a physically projected %s entity without overwriting unselected values",
    async (policy) => {
      const storage = new MemoryStorageDriver();
      const database = new DuraxisDatabase({
        storage,
        ...(policy === "segmented"
          ? { recordFormat: "segmented" as const }
          : { physicalStorage: { strategy: "adaptive" as const, records: { policy } } }),
        optimizer: { strategy: "cost-based", statistics: { autoAnalyze: false, persist: false } },
      });
      const orm = new DuraxisORM({ database, entities: [Product], schema: { mode: "create" } });
      await orm.initialize();
      try {
        const repository = orm.getRepository(Product);
        const original = await repository.save({
          name: "large".repeat(60000),
          price: 42,
          stock: 7,
        });
        const before = storage.getMetrics();
        const partial = await repository
          .createQueryBuilder()
          .select(["price"])
          .where("id", "eq", original.id)
          .getOne();
        expect(partial).not.toBeNull();
        expect(Object.keys(partial!).sort()).toEqual(["id", "price"]);
        expect(storage.getMetrics().bytesRead - before.bytesRead).toBeLessThan(30000);
        partial!.price = 43;
        const saved = await repository.save(partial!);
        expect(saved).toMatchObject({
          name: original.name,
          stock: 7,
          price: 43,
          reference: original.reference,
          createdAt: original.createdAt,
        });
        expect(
          (await repository.createQueryBuilder().where("id", "eq", original.id).getOne())?.name,
        ).toBe(original.name);
      } finally {
        await orm.close();
      }
    },
  );
  it("safely saves a logically projected entity with the CBO enabled", async () => {
    const database = new DuraxisDatabase({
      storage: new MemoryStorageDriver(),
      optimizer: { strategy: "cost-based", storageProfile: "memory" },
    });
    const orm = new DuraxisORM({ database, entities: [Product], schema: { mode: "create" } });
    await orm.initialize();
    try {
      const repository = orm.getRepository(Product);
      const original = await repository.save({ name: "Notebook", price: 3500, stock: 7 });
      await database.analyze("generated_products");
      const partial = await repository.createQueryBuilder().select(["name"]).getOne();
      expect(partial).not.toBeNull();
      expect(Object.keys(partial!)).toEqual(["id", "name"]);
      partial!.name = "Renamed";
      const saved = await repository.save(partial!);
      expect(saved).toMatchObject({
        id: original.id,
        name: "Renamed",
        price: 3500,
        stock: 7,
        active: true,
        reference: original.reference,
        createdAt: original.createdAt,
      });
    } finally {
      await orm.close();
    }
  });
  it("saves plain objects and returns complete entities with defaults, generated fields and dates", async () => {
    const { orm, database, tick } = await setup();
    const repository: Repository<Product> = orm.getRepository(Product);
    const input = { name: "Notebook", price: 3500 };
    const product: Product = await repository.save(input);
    expectTypeOf(product.id).toEqualTypeOf<number>();
    expectTypeOf(product.createdAt).toEqualTypeOf<Date>();
    expectTypeOf(product.active).toEqualTypeOf<boolean>();
    expect(product).toBeInstanceOf(Product);
    expect(product.describe()).toBe("Notebook");
    expect(input).toEqual({ name: "Notebook", price: 3500 });
    expect(product).toMatchObject({ id: 1, stock: 0, active: true, orderNumber: 1 });
    expect(product.createdAt).toEqual(product.updatedAt);
    expect(product.reference).toMatch(/^[\da-f-]{14}7/);
    const before = product.updatedAt;
    expect(repository.create({ name: "memory" })).not.toHaveProperty("id");
    tick();
    const updated = (
      await repository.update(product.id, { price: 3200 }, { returning: "entities" })
    ).entities![0]!;
    expect(updated).toMatchObject({
      ...product,
      price: 3200,
      updatedAt: new Date("2026-01-01T00:00:01.000Z"),
    });
    expect(updated.updatedAt.getTime()).toBeGreaterThan(before.getTime());
    const saved = await repository.save({ id: product.id, stock: 15, price: undefined });
    expect(saved).toMatchObject({ ...updated, stock: 15 });
    expect(await repository.findById(product.id)).toEqual(saved);
    expect(await database.getDocument("generated_products", 1)).not.toHaveProperty("product_id");
    await expect(repository.insert({ id: 1, name: "duplicate", price: 1 })).rejects.toThrow();
    expect(await repository.update(999, { price: 1 })).toMatchObject({
      matchedCount: 0,
      modifiedCount: 0,
    });
    await expect(repository.update(1, { id: 2 })).rejects.toThrow();
    await expect(repository.update(1, { reference: "different" })).rejects.toThrow();
    await expect(repository.save({ name: "missing price" })).rejects.toThrow("price");
    await expect(
      orm.transaction(async (tx) => {
        await tx.getRepository(Product).save({ name: "rollback", price: 1 });
        throw Error("abort");
      }),
    ).rejects.toThrow("abort");
    expect((await repository.save({ name: "second", price: 0 })).id).toBe(2);
    const found = await repository.find({ where: { id: { gt: 0 } }, orderBy: { id: "DESC" } });
    expect(found.map((item) => item.id)).toEqual([2, 1]);
    await database.verifyIntegrity();
  });
  it("generates a date primary key and rejects collisions while preserving its identity", async () => {
    const { orm, tick } = await setup();
    const repository = orm.getRepository(Event);
    const event = await repository.save({ description: "Application started" });
    expect(event.timestamp).toBeInstanceOf(Date);
    expect(await repository.findById(event.timestamp)).toEqual(event);
    await expect(repository.save({ description: "collision" })).rejects.toThrow("already exists");
    tick();
    expect(
      (
        await repository.update(
          event.timestamp,
          { description: "updated" },
          { returning: "entities" },
        )
      ).entities![0]!.timestamp,
    ).toEqual(event.timestamp);
    expect(
      (await repository.upsert({ timestamp: event.timestamp, description: "upserted" }))
        .description,
    ).toBe("upserted");
  });
  it("loads numeric and date relations and junctions and generates timestamps for SET_NULL", async () => {
    const { orm, database, tick } = await setup([Parent, Child, Tag]);
    const parent = await orm.getRepository(Parent).save({});
    const child = await orm.getRepository(Child).save({ parentId: parent.id });
    const tag = await orm.getRepository(Tag).save({ id: new Date("2026-01-01T00:00:00.000Z") });
    await orm.getRepository(Parent).relations("tags").add(parent.id, tag.id);
    expect(
      (await orm.getRepository(Child).findById(child.id, { relations: { parent: true } }))?.parent
        ?.id,
    ).toBe(parent.id);
    const loaded = await orm
      .getRepository(Parent)
      .findById(parent.id, { relations: { children: true, tags: true } });
    expect(loaded?.children.map((item) => item.id)).toEqual([child.id]);
    expect(loaded?.tags.map((item) => item.id)).toEqual([tag.id]);
    expect(
      (
        await orm.getRepository(Tag).findById(tag.id, { relations: { parents: true } })
      )?.parents.map((item) => item.id),
    ).toEqual([parent.id]);
    tick();
    await orm.getRepository(Parent).delete(parent.id);
    const orphan = await orm.getRepository(Child).findById(child.id);
    expect(orphan?.parentId).toBeNull();
    expect(orphan?.created).toEqual(child.created);
    expect(orphan!.updated.getTime()).toBeGreaterThan(child.updated.getTime());
    await database.verifyIntegrity();
  });
  it("rejects contradictory metadata during registration", () => {
    @Entity("invalid_primary")
    class Invalid {
      @Column({ type: "boolean", primary: true }) id!: boolean;
    }
    expect(() => new MetadataRegistry([Invalid])).toThrow("primary");
    @Entity("invalid_update")
    class InvalidUpdate {
      @PrimaryColumn({ type: "string" }) id!: string;
      @Column({ type: "date", immutable: true, onUpdate: { kind: "now" } }) update!: Date;
    }
    expect(() => new MetadataRegistry([InvalidUpdate])).toThrow("update");
  });
});

it("rejects unsupported per-query lock requests instead of returning unprotected records", async () => {
  const { orm } = await setup();
  const repository = orm.getRepository(Product);
  const lock = { lock: { mode: "pessimistic_write" } };
  await expect(repository.findById(1, lock as never)).rejects.toThrow(
    "Record locking requires a transaction context",
  );
  await expect(repository.find(lock as never)).rejects.toThrow(
    "Record locking requires a transaction context",
  );
  await orm.close();
});
