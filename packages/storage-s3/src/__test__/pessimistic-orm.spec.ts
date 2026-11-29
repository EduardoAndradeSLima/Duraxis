import { decodeObject } from "../s3-object.codec.js";
import "reflect-metadata";
import { afterEach, expect, it } from "vitest";
import {
  DuraxisDatabase,
  TransactionConcurrency,
  TransactionConflictError,
  RecordLockManager,
} from "@duraxis/core";
import { Column, Entity, PrimaryGeneratedColumn, DuraxisORM } from "@duraxis/orm";
import { S3StorageDriver } from "../index.js";
import { FakeS3, testOptions } from "./fake-s3.js";

@Entity("locked_orm_accounts")
class Account {
  @PrimaryGeneratedColumn("uuid") id!: string;
  @Column({ type: "string", required: true, unique: true }) email!: string;
  @Column({ type: "number", default: 0 }) balance!: number;
}
const drivers: S3StorageDriver[] = [];
afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close()));
});

it("protects hydrated ORM selectors, QueryBuilder pages and generated inserts across independent S3 clients", async () => {
  new FakeS3().install();
  const stores = [new S3StorageDriver(testOptions), new S3StorageDriver(testOptions)];
  drivers.push(...stores);
  const databases = stores.map((storage) => new DuraxisDatabase({ storage }));
  const orms = databases.map(
    (database) => new DuraxisORM({ database, entities: [Account], schema: { mode: "create" } }),
  );
  await orms[0]!.initialize();
  await orms[1]!.initialize();
  let firstId = "",
    secondId = "";
  await orms[0]!.transaction(
    async (manager) => {
      const repository = manager.getRepository(Account);
      const first = await repository.save({ email: "first", balance: 1 });
      firstId = first.id;
      const second = await repository.save({ email: "second", balance: 2 });
      secondId = second.id;
      expect(first).toBeInstanceOf(Account);
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  await orms[0]!.transaction(
    async (manager) => {
      const repository = manager.getRepository(Account);
      expect(
        (
          await repository.findOne({
            where: { email: "first" },
            lock: { mode: "pessimistic_write" },
          })
        )?.id,
      ).toBe(firstId);
      await expect(
        orms[1]!.getRepository(Account).update(firstId, { balance: 99 }),
      ).rejects.toThrow();
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  await orms[0]!.transaction(
    async (manager) => {
      await manager.getRepository(Account).findById(firstId);
      await orms[1]!.transaction(
        async (other) => {
          const selected = await other
            .getRepository(Account)
            .createQueryBuilder()
            .orderBy("balance", "ASC")
            .setLock("pessimistic_write")
            .setOnLocked("skip_locked")
            .limit(1)
            .getPage();
          expect(selected.items.map((item) => item.id)).toEqual([secondId]);
          expect(selected.items[0]).toBeInstanceOf(Account);
          expect(selected.nextCursor).toBeNull();
          await other.getRepository(Account).update(secondId, { balance: 20 });
        },
        { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
      );
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  expect((await orms[0]!.getRepository(Account).findById(secondId))!.balance).toBe(20);
  await Promise.all(orms.map((orm) => orm.close()));
  await Promise.all(databases.map((database) => database.close()));
});

it("cleans released ownership in bounded CAS pages without disturbing an active owner", async () => {
  new FakeS3().install();
  const stores = [new S3StorageDriver(testOptions), new S3StorageDriver(testOptions)];
  drivers.push(...stores);
  const [first, second] = stores.map((storage) => new DuraxisDatabase({ storage }));
  await first!.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number", default: 0 } },
    indexes: [],
  });
  await first!.transaction(async (tx) => {
    for (const id of [1, 2, 3]) await tx.insertDocument("accounts", { id });
  });
  await first!.transaction(
    async (tx) => {
      await tx.getDocument("accounts", 1);
      await tx.getDocument("accounts", 2);
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  const manager = new RecordLockManager(stores[0]!);
  const before = await manager.load();
  await first!.transaction(
    async (owner) => {
      await owner.getDocument("accounts", 3);
      let cursor: string | undefined,
        removed = 0;
      do {
        const result = await second!.cleanupOwnership({ limit: 1, afterLock: cursor });
        cursor = result.nextLock;
        removed += result.removedLocks;
      } while (cursor);
      expect(removed).toBe(2);
      expect((await manager.load()).head.dataGeneration).toBe(before.head.dataGeneration);
      await expect(
        second!.transaction((tx) => tx.updateDocument("accounts", 3, { balance: 1 })),
      ).rejects.toBeInstanceOf(TransactionConflictError);
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  await second!.cleanupOwnership({ limit: 10 });
  const after = await manager.load();
  expect(after.head.lockRoot).toBeNull();
  const leases = await manager.tables.entries(after.head.leaseRoot, true, 10);
  expect(leases).toHaveLength(2);
  for (const entry of leases)
    expect(entry.value).toMatchObject({ state: "revoked", lockCount: 0, outcome: "committed" });
  manager.dispose();
  await Promise.all([first!.close(), second!.close()]);
});

it("supports explicit point and selector locking in an optimistic ORM transaction, including absent IDs", async () => {
  new FakeS3().install();
  const stores = [new S3StorageDriver(testOptions), new S3StorageDriver(testOptions)];
  drivers.push(...stores);
  const databases = stores.map((storage) => new DuraxisDatabase({ storage }));
  const orms = databases.map(
    (database) => new DuraxisORM({ database, entities: [Account], schema: { mode: "create" } }),
  );
  await orms[0]!.initialize();
  await orms[1]!.initialize();
  const account = await orms[0]!.getRepository(Account).save({ email: "existing", balance: 10 });
  const absent = "00000000-0000-4000-8000-000000000000";
  await orms[0]!.transaction(async (manager) => {
    const repository = manager.getRepository(Account);
    expect(await repository.findById(absent, { lock: { mode: "pessimistic_write" } })).toBeNull();
    await expect(
      orms[1]!.getRepository(Account).save({ id: absent, email: "absent" }),
    ).rejects.toThrow();
    const selected = await repository
      .createQueryBuilder()
      .where("email", "eq", "existing")
      .setLock("pessimistic_write")
      .getOne();
    expect(selected!.id).toBe(account.id);
    await expect(
      orms[1]!.getRepository(Account).update(account.id, { balance: 99 }),
    ).rejects.toThrow();
    await repository.update(account.id, { balance: 11 });
  });
  expect((await orms[1]!.getRepository(Account).findById(account.id))!.balance).toBe(11);
  await Promise.all(orms.map((orm) => orm.close()));
  await Promise.all(databases.map((database) => database.close()));
});

it("reclaims terminal lease receipts only after retention, preserving the monotonic fence", async () => {
  new FakeS3().install();
  const storage = new S3StorageDriver(testOptions);
  drivers.push(storage);
  const database = new DuraxisDatabase({ storage });
  await database.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true } },
    indexes: [],
  });
  await database.transaction((tx) => tx.insertDocument("accounts", { id: 1 }));
  await database.transaction((tx) => tx.getDocument("accounts", 1), {
    concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
  });
  const manager = new RecordLockManager(storage),
    before = await manager.load();
  expect((await database.cleanupOwnership()).removedLocks).toBe(1);
  expect((await database.cleanupOwnership()).removedLeases).toBe(0);
  const originalNow = Date.now;
  const { vi } = await import("vitest");
  const clock = vi.spyOn(Date, "now").mockReturnValue(originalNow() + 25 * 60 * 60_000);
  try {
    expect((await database.cleanupOwnership()).removedLeases).toBe(1);
    const after = await manager.load();
    expect(after.head.lockRoot).toBeNull();
    expect(after.head.leaseRoot).toBeNull();
    expect(after.head.fencingSequence).toBe(before.head.fencingSequence);
    expect(after.head.dataGeneration).toBe(before.head.dataGeneration);
  } finally {
    clock.mockRestore();
    manager.dispose();
    await database.close();
  }
});

it("reuses prepared data after control-only CAS contention and preserves a new foreign lock", async () => {
  const fake = new FakeS3();
  fake.install();
  const stores = [new S3StorageDriver(testOptions), new S3StorageDriver(testOptions)];
  drivers.push(...stores);
  const [first, second] = stores.map((storage) => new DuraxisDatabase({ storage }));
  await first!.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await first!.transaction(async (tx) => {
    await tx.insertDocument("accounts", { id: 1, balance: 1 });
    await tx.insertDocument("accounts", { id: 2, balance: 2 });
  });
  const manager = new RecordLockManager(stores[1]!);
  let armed = false,
    raced = false,
    transactionId = "";
  let foreign: Awaited<ReturnType<RecordLockManager["acquire"]>> | undefined;
  const { PutObjectCommand } = await import("@aws-sdk/client-s3");
  fake.before = async (command) => {
    if (
      armed &&
      command instanceof PutObjectCommand &&
      command.input.Key?.endsWith("/__duraxis/v1/manifest")
    ) {
      const payload = JSON.parse(
        new TextDecoder().decode(decodeObject(command.input.Body as Uint8Array)),
      );
      if (payload.dataGeneration === transactionId) {
        armed = false;
        raced = true;
        foreign = await manager.acquire(manager.tables.resource("accounts", 2), undefined);
      }
    }
  };
  fake.calls.length = 0;
  await first!.transaction(
    async (tx) => {
      transactionId = tx.id;
      await tx.updateDocument("accounts", 1, { balance: 10 });
      armed = true;
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  expect(raced).toBe(true);
  expect(
    fake.calls.filter(
      (command) =>
        command instanceof PutObjectCommand &&
        command.input.Key?.includes("/__duraxis/v1/objects/"),
    ),
  ).toHaveLength(1);
  expect((await first!.getDocument("accounts", 1))!.balance).toBe(10);
  await expect(
    second!.transaction((tx) => tx.updateDocument("accounts", 2, { balance: 99 })),
  ).rejects.toBeInstanceOf(TransactionConflictError);
  const current = await manager.load();
  expect(
    (await manager.tables.lock(current.head.lockRoot, manager.tables.resource("accounts", 2)))!
      .ownerId,
  ).toBe(foreign!.identity.ownerId);
  await manager.rollback(foreign!.identity);
  manager.dispose();
  await Promise.all([first!.close(), second!.close()]);
});
