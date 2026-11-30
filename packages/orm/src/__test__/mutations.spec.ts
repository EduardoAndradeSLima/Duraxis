import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncDiskStorageDriver } from "@duraxis/storage-disk";
import { describe, expect, it } from "vitest";
import { DuraxisDatabase, TransactionConcurrency } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import {
  Column,
  Entity,
  PrimaryColumn,
  Index,
  DuraxisORM,
  MultipleRecordsFoundError,
  ChunkMutationError,
} from "../index.js";
@Entity("mutation_users")
class User {
  @PrimaryColumn({ type: "number" }) id!: number;
  @Index({ unique: true }) @Column({ type: "string", name: "email_address" }) email!: string;
  @Index() @Column({ type: "string" }) status!: string;
}
async function fixture() {
  const database = new DuraxisDatabase({ storage: new MemoryStorageDriver() });
  const orm = new DuraxisORM({ database, entities: [User], schema: { mode: "create" } });
  await orm.initialize();
  const users = orm.getRepository(User);
  for (let id = 1; id <= 5; id++)
    await users.insert({ id, email: `${id}@test`, status: "pending" });
  return { database, orm, users };
}
describe("repository mutations", () => {
  it("persists indexed and streamed mutations with the disk driver", async () => {
    const directory = await mkdtemp(join(tmpdir(), "duraxis-mutation-"));
    const database = new DuraxisDatabase({
      storage: await AsyncDiskStorageDriver.open({ directory }),
    });
    const orm = new DuraxisORM({ database, entities: [User], schema: { mode: "create" } });
    try {
      await orm.initialize();
      const users = orm.getRepository(User);
      await users.insert({ id: 1, email: "disk@test", status: "pending" });
      async function* updates() {
        yield { where: { email: "disk@test" }, changes: { status: "disk" } };
      }
      expect((await users.updateBatch(updates())).modifiedCount).toBe(1);
      expect((await users.findById(1))?.status).toBe("disk");
      expect((await users.deleteMany({ status: "disk" })).deletedCount).toBe(1);
      await database.verifyIntegrity();
    } finally {
      await orm.close();
      await database.close({ closeStorage: true });
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("maps predicates and patches, returns compact counts and requested post-update entities", async () => {
    const { users } = await fixture();
    const result = await users.updateOne(
      { email: "1@test" },
      { status: "active" },
      { returning: "entities" },
    );
    expect(result).toMatchObject({ matchedCount: 1, modifiedCount: 1 });
    expect(result.entities?.[0]).toBeInstanceOf(User);
    expect(result.entities?.[0]?.status).toBe("active");
    await expect(users.deleteOne({ status: "pending" })).rejects.toBeInstanceOf(
      MultipleRecordsFoundError,
    );
    expect((await users.updateByIds([2, 2, 3], { status: "active" })).modifiedCount).toBe(2);
    expect((await users.deleteMany({ status: "active" })).deletedCount).toBe(3);
  });
  it("supports specialized immutable builders and explain", async () => {
    const { users } = await fixture();
    const base = users.createQueryBuilder().update({ status: "active" });
    const selected = base.where("email", "eq", "1@test");
    const plan = await selected.explain();
    expect(plan.plan.accessPolicy).toBe("require-index");
    expect((await selected.execute()).modifiedCount).toBe(1);
    expect(() => base.execute()).toThrow("predicate");
    expect(() => users.createQueryBuilder().limit(1).delete()).toThrow("limits");
    expect(
      (await users.createQueryBuilder().delete().where("id", "in", [4, 5]).execute()).deletedCount,
    ).toBe(2);
  });
  it("streams atomic and independent chunks and exposes committed progress on input failures", async () => {
    const { users, orm } = await fixture();
    let closed = false;
    async function* source() {
      try {
        for (let id = 1; id <= 4; id++) yield { id, changes: { status: "active" } };
        throw new Error("stream failed");
      } finally {
        closed = true;
      }
    }
    let failure: unknown;
    try {
      await users.updateBatch(source(), { mode: "chunked", batchSize: 2 });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ChunkMutationError);
    expect(failure).toMatchObject({
      committedChunks: 2,
      committedOperations: 4,
      result: { modifiedCount: 4 },
    });
    expect(closed).toBe(true);
    expect(await users.count({ where: { status: "active" } })).toBe(4);
    await expect(
      orm.transaction((manager) =>
        manager.getRepository(User).deleteByIds([1], { mode: "chunked" }),
      ),
    ).rejects.toThrow("inside a transaction");
  });
  it("aborts externally scoped transactions after a caught batch failure", async () => {
    const { users, orm } = await fixture();
    await expect(
      orm.transaction(async (manager) => {
        try {
          await manager.getRepository(User).updateBatch([
            { id: 1, changes: { status: "active" } },
            { id: 1, changes: { status: "other" } },
          ]);
        } catch {}
      }),
    ).rejects.toThrow();
    expect((await users.findById(1))?.status).toBe("pending");
  });
  it("supports pessimistic mutation builders", async () => {
    const { orm, users } = await fixture();
    await orm.transaction(
      async (manager) => {
        expect(
          (
            await manager
              .getRepository(User)
              .createQueryBuilder()
              .update({ status: "active" })
              .where("email", "eq", "1@test")
              .setLock("pessimistic_write")
              .setOnLocked("nowait")
              .execute()
          ).modifiedCount,
        ).toBe(1);
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    );
    expect((await users.findById(1))?.status).toBe("active");
  });
});
