import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisORM, isDuraxisEntity } from "../index.js";

it("discovers CommonJS-decorated relationships and joins them through ESM", async () => {
  const cjs = createRequire(import.meta.url)(
    "../../dist/index.cjs",
  ) as typeof import("../index.js");
  class Item {
    id!: string;
    parentId!: string | null;
    parent?: Item | null;
    children?: Item[];
  }
  cjs.Entity("mixed_module_items")(Item);
  cjs.PrimaryColumn({ type: "string" })(Item.prototype, "id");
  cjs.Column({ type: "string", nullable: true })(Item.prototype, "parentId");
  cjs.ManyToOne(() => Item, { foreignKey: "parentId" })(Item.prototype, "parent");
  cjs.OneToMany(
    () => Item,
    (item) => item.parent,
  )(Item.prototype, "children");
  expect(isDuraxisEntity(Item)).toBe(true);
  const database = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
  const orm = new DuraxisORM({ database, entities: [Item], schema: { mode: "create" } });
  try {
    await orm.initialize();
    const repository = orm.getRepository(Item);
    await repository.insert({ id: "p", parentId: null });
    await repository.insert({ id: "c", parentId: "p" });
    const parent = await repository
      .createQueryBuilder("item")
      .leftJoinAndSelect("item.children", "child")
      .where("item.id", "eq", "p")
      .getOne();
    expect(parent?.children?.map((child) => child.id)).toEqual(["c"]);
  } finally {
    await orm.close();
    await database.close();
  }
});
