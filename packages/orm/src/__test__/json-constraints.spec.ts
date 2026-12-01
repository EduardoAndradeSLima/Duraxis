import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncDiskStorageDriver } from "@duraxis/storage-disk";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { DuraxisDatabase, ResourceExhaustedError } from "@duraxis/core";
import { describe, expect, it } from "vitest";
import { Column, Entity, PrimaryColumn, Index, DuraxisORM, exportSchema } from "../index.js";

@Entity("json_products")
class Product {
  @PrimaryColumn({ type: "number" }) id!: number;
  @Index() @Column({ type: "string", minLength: 1, maxLength: 5 }) name!: string;
  @Column({ type: "number", min: 0, max: 100, integer: true }) score!: number;
  @Column({ type: "json", default: { kind: "uuid", version: 4, nested: [] } }) metadata!: Record<
    string,
    unknown
  >;
  @Column({ type: "json", default: [] }) permissions!: string[];
  @Column({ type: "json", nullable: true }) settings!: Record<string, unknown> | null;
}

describe.each(["memory", "disk"])("JSON ORM on %s", (driver) => {
  it("preserves schema, hydrates JSON, replaces values and rolls back atomic batches", async () => {
    const directory = await mkdtemp(join(tmpdir(), "duraxis-json-"));
    const open = async () =>
      driver === "disk"
        ? await AsyncDiskStorageDriver.open({ directory })
        : new MemoryStorageDriver();
    let storage = await open();
    let database = new DuraxisDatabase({ storage });
    let orm = new DuraxisORM({ database, entities: [Product], schema: { mode: "create" } });
    try {
      await orm.initialize();
      let products = orm.getRepository(Product);
      const a = await products.insert({ id: 1, name: "one", score: 0, settings: null });
      const b = await products.insert({ id: 2, name: "two", score: 100 });
      expect(a.permissions).toEqual([]);
      expect(b.permissions).not.toBe(a.permissions);
      expect(a.metadata).toEqual({ kind: "uuid", version: 4, nested: [] });
      await products.updateById(1, { metadata: { theme: "dark" }, permissions: ["read"] });
      expect(
        (
          await products.find({ where: { name: "one" }, projection: ["metadata", "permissions"] })
        )[0],
      ).toMatchObject({ metadata: { theme: "dark" }, permissions: ["read"] });
      for (const changes of [{ name: "longer" }, { score: 0.5 }, { metadata: { x: undefined } }]) {
        await expect(products.updateById(1, changes)).rejects.toThrow();
        await expect(products.save({ id: 1, ...changes })).rejects.toThrow();
      }
      async function* updates() {
        yield { id: 1, changes: { score: 10 } };
        yield { id: 2, changes: { score: 101 } };
      }
      await expect(products.updateBatch(updates())).rejects.toThrow();
      expect((await products.findById(1))?.score).toBe(0);
      await expect(
        products.updateMany({ name: { in: ["one", "two"] } }, { score: -1 }),
      ).rejects.toThrow();
      expect((await products.findById(2))?.score).toBe(100);
      expect(() =>
        products.createQueryBuilder().where("metadata" as "name", "eq", "invalid"),
      ).toThrow();
      await expect(products.find({ orderBy: { metadata: "ASC" } } as never)).rejects.toThrow();
      expect(Array.isArray(exportSchema([Product])[0]?.fields?.permissions.default)).toBe(true);
      await expect(
        database.transaction((tx) =>
          tx.alterCollection("json_products", {
            ...exportSchema([Product])[0]!,
            fields: {
              ...exportSchema([Product])[0]!.fields,
              name: { type: "string", maxLength: 2 },
            },
          }),
        ),
      ).rejects.toThrow();
      expect((await products.findById(1))?.name).toBe("one");
      await database.verifyIntegrity();
      await orm.close();
      await database.close({ closeStorage: driver === "disk" });
      if (driver === "disk") storage = await open();
      database = new DuraxisDatabase({ storage });
      orm = new DuraxisORM({ database, entities: [Product], schema: { mode: "validate-managed" } });
      await orm.initialize();
      products = orm.getRepository(Product);
      expect((await products.findById(1))?.metadata).toEqual({ theme: "dark" });
      expect((await products.insert({ id: 3, name: "new", score: 1 })).permissions).toEqual([]);
      await database.verifyIntegrity();
    } finally {
      await orm.close();
      await database.close({ closeStorage: true });
      await rm(directory, { recursive: true, force: true });
    }
  });
});

it("captures ORM writes before transaction acquisition and preserves Core resource errors", async () => {
  const database = new DuraxisDatabase({
    storage: new MemoryStorageDriver(),
    resources: { maxDocumentBytes: 4096, maxDocumentDepth: 100 },
  });
  const orm = new DuraxisORM({ database, entities: [Product], schema: { mode: "create" } });
  await orm.initialize();
  try {
    const products = orm.getRepository(Product);
    const input = { id: 1, name: "one", score: 1, metadata: { nested: [] as string[] } };
    const insert = products.insert(input);
    input.metadata.nested.push("changed");
    expect((await insert).metadata).toEqual({ nested: [] });
    await expect(
      products.save({ id: 1, metadata: { text: "x".repeat(5000) } }),
    ).rejects.toBeInstanceOf(ResourceExhaustedError);
    try {
      await products.updateBatch([{ id: 1, changes: { metadata: { text: "x".repeat(5000) } } }], {
        mode: "chunked",
        batchSize: 1,
      });
      throw new Error("expected resource rejection");
    } catch (error) {
      expect((error as Error).cause).toBeInstanceOf(ResourceExhaustedError);
    }
    let calls = 0;
    await expect(
      products.updateBatch(
        [
          {
            id: 1,
            changes: {
              metadata: {
                toJSON() {
                  calls++;
                  return {};
                },
              },
            },
          },
        ],
        { mode: "chunked", batchSize: 1 },
      ),
    ).rejects.toThrow();
    expect(calls).toBe(0);
    expect((await products.findById(1))?.metadata).toEqual({ nested: [] });
    expect(database.getMetrics().resources.current.workingBytes).toBe(0);
  } finally {
    await orm.close();
    await database.close();
  }
});
