import { DuraxisDatabase, TransactionConflictError, TransactionConcurrency } from "@duraxis/core";
import { Column, DuraxisORM, Entity, Index, PrimaryColumn } from "@duraxis/orm";
import { expect, it } from "vitest";
import type { S3StorageDriver } from "../../index.js";

@Entity("s3_users")
class User {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Index() @Column({ type: "string", required: true }) name!: string;
}

export function defineDatabaseScenarios(fixture: () => () => S3StorageDriver): void {
  it("executes native multi-stage indexed joins with transaction overlays on S3", async () => {
    const db = new DuraxisDatabase({ storage: fixture()() });
    try {
      await db.defineCollection({
        name: "join_users",
        fields: { id: { type: "number", primary: true } },
        indexes: [],
      });
      await db.defineCollection({
        name: "join_posts",
        fields: { id: { type: "number", primary: true }, user: { type: "number" } },
        indexes: [{ name: "by_user", unique: false, field: "user" }],
      });
      await db.transaction(async (tx) => {
        for (const id of [1, 2, 3]) await tx.insertDocument("join_users", { id });
        for (const id of [1, 2, 3, 4])
          await tx.insertDocument("join_posts", { id, user: (id % 2) + 1 });
      });
      const query = {
        collection: "join_users",
        alias: "u",
        resultMode: "roots" as const,
        joinBatchSize: 2,
        joins: [
          {
            type: "left" as const,
            source: "u",
            alias: "p",
            collection: "join_posts",
            keys: [{ source: "$id", target: "user" }],
          },
          {
            type: "left" as const,
            source: "p",
            alias: "owner",
            collection: "join_users",
            keys: [{ source: "user", target: "$id" }],
          },
        ],
      };
      const rows = await db.queryAll(query);
      expect(rows.map((row) => row.matches?.length)).toEqual([2, 2, 1]);
      expect(rows[2]?.matches?.[0]?.p).toBeNull();
      await db.transaction(async (tx) => {
        await tx.insertDocument("join_posts", { id: 5, user: 3 });
        const selected = [];
        for await (const row of tx.query(query)) selected.push(row);
        expect(selected[2]?.matches?.[0]?.owner?.id).toBe(3);
      });
    } finally {
      await db.close();
    }
  });
  it("rejects stale writers after schema publication across independent S3 clients", async () => {
    const create = fixture();
    const first = new DuraxisDatabase({ storage: create() });
    const second = new DuraxisDatabase({ storage: create() });
    const schema = {
      name: "schema_race",
      fields: {
        id: { type: "number" as const, primary: true },
        score: { type: "number" as const },
      },
      indexes: [],
    };
    let ready!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await first.defineCollection(schema);
      const stale = first.transaction(async (tx) => {
        await tx.insertDocument("schema_race", { id: 1, score: -1 });
        ready();
        await gate;
      });
      const rejected = expect(stale).rejects.toBeInstanceOf(TransactionConflictError);
      await started;
      await second.transaction((tx) =>
        tx.alterCollection("schema_race", {
          ...schema,
          fields: { ...schema.fields, score: { type: "number", min: 0 } },
        }),
      );
      release();
      await rejected;
      expect(await second.getDocument("schema_race", 1)).toBeNull();
      await second.verifyIntegrity();
    } finally {
      release?.();
      await Promise.all([first.close(), second.close()]);
    }
  });
  it("persists JSON defaults and constraints across S3 clients and rejects invalid writes atomically", async () => {
    const create = fixture();
    const first = new DuraxisDatabase({ storage: create() });
    const second = new DuraxisDatabase({ storage: create() });
    try {
      await first.defineCollection({
        name: "json_values",
        fields: {
          id: { type: "number", primary: true },
          label: { type: "string", minLength: 1, maxLength: 10 },
          score: { type: "number", min: 0, max: 100, integer: true },
          data: { type: "json", default: [] },
        },
        indexes: [{ name: "label", field: "label", unique: false }],
      });
      await first.transaction((tx) =>
        tx.insertDocument("json_values", {
          id: 1,
          label: "one",
          score: 1,
          data: { nested: [null, true] },
        }),
      );
      expect((await second.findByIndex("json_values", "label", "one"))[0]?.document.data).toEqual({
        nested: [null, true],
      });
      await expect(
        first.transaction(async (tx) => {
          await tx.insertDocument("json_values", { id: 2, label: "two", score: 2 });
          await tx.updateDocument("json_values", 1, { data: { invalid: undefined } });
        }),
      ).rejects.toThrow();
      expect(await second.getDocument("json_values", 2)).toBeNull();
      await expect(
        first.transaction((tx) => tx.updateDocument("json_values", 1, { score: 1.5 })),
      ).rejects.toThrow();
      await first.transaction((tx) =>
        tx.updateDocument("json_values", 1, { data: ["replacement"] }),
      );
      expect((await second.getDocument("json_values", 1))?.data).toEqual(["replacement"]);
      expect(
        (
          await first.transaction((tx) =>
            tx.insertDocument("json_values", { id: 3, label: "three", score: 3 }),
          )
        ).document.data,
      ).toEqual([]);
      await first.verifyIntegrity();
    } finally {
      await first.close();
      await second.close();
    }
  });
  it("executes indexed atomic and streamed mutations through independent S3 clients", async () => {
    const create = fixture();
    const first = new DuraxisDatabase({ storage: create() });
    const second = new DuraxisDatabase({ storage: create() });
    try {
      await first.defineCollection({
        name: "mutations",
        fields: {
          id: { type: "number", primary: true },
          group: { type: "string" },
          value: { type: "number" },
        },
        indexes: [{ name: "group", field: "group", unique: false }],
      });
      await first.transaction(async (tx) => {
        for (let id = 0; id < 8; id++)
          await tx.insertDocument("mutations", { id, group: id % 2 ? "odd" : "even", value: 0 });
      });
      expect(
        (
          await first.transaction((tx) =>
            tx.updateMany(
              "mutations",
              { type: "comparison", field: "group", operator: "eq", value: "odd" },
              { value: 5 },
            ),
          )
        ).modifiedCount,
      ).toBe(4);
      async function* updates() {
        yield { id: 0, changes: { value: 10 } };
        yield { id: 2, changes: { value: 20 } };
      }
      expect(
        (
          await second.transaction((tx) => tx.updateBatch("mutations", updates()), {
            concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
          })
        ).modifiedCount,
      ).toBe(2);
      expect((await first.getDocument("mutations", 2))?.value).toBe(20);
      expect(
        (await second.transaction((tx) => tx.deleteByIds("mutations", [0, 0, 2]))).deletedCount,
      ).toBe(2);
      await first.verifyIntegrity();
    } finally {
      await first.close({ closeStorage: true });
      await second.close({ closeStorage: true });
    }
  });
  it("commits independent pessimistic records across independent storage clients", async () => {
    const create = fixture();
    const first = new DuraxisDatabase({ storage: create() }),
      second = new DuraxisDatabase({ storage: create() });
    try {
      await first.defineCollection({
        name: "accounts",
        fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
        indexes: [],
      });
      await first.transaction(async (tx) => {
        for (const id of [1, 2]) await tx.insertDocument("accounts", { id, balance: 10 });
      });
      let arrived = 0,
        release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const callbacks = [0, 0];
      await Promise.all(
        [first, second].map((database, index) =>
          database.transaction(
            async (tx) => {
              callbacks[index]!++;
              const id = index + 1,
                row = await tx.getDocument("accounts", id);
              if (++arrived === 2) release();
              await gate;
              await tx.updateDocument("accounts", id, { balance: (row!.balance as number) + 1 });
            },
            { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
          ),
        ),
      );
      expect(callbacks).toEqual([1, 1]);
      expect((await first.getDocument("accounts", 1))!.balance).toBe(11);
      expect((await first.getDocument("accounts", 2))!.balance).toBe(11);
    } finally {
      await Promise.all([
        first.close({ closeStorage: true }),
        second.close({ closeStorage: true }),
      ]);
    }
  });

  it("publishes generated documents and counters atomically and recovers them through independent S3 instances", async () => {
    const create = fixture();
    const first = new DuraxisDatabase({ storage: create() });
    await first.defineCollection({
      name: "generated",
      fields: {
        id: { type: "number", primary: true, generated: "increment" },
        serial: { type: "number", generated: "increment", unique: true },
        uuid: { type: "string", generated: "uuidv7", unique: true },
        created: { type: "date", default: { kind: "now" }, immutable: true },
      },
      indexes: [],
    });
    const inserted = await first.transaction((tx) => tx.insertDocument("generated", {}));
    await expect(
      first.transaction(async (tx) => {
        await tx.insertDocument("generated", {});
        throw Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    await first.close({ closeStorage: true });
    const reopened = new DuraxisDatabase({ storage: create() });
    try {
      expect(await reopened.getDocument("generated", 1)).toEqual(inserted.document);
      const next = await reopened.transaction((tx) => tx.insertDocument("generated", {}));
      expect(next.id).toBe(2);
      expect(next.document.serial).toBe(2);
      await reopened.verifyIntegrity();
    } finally {
      await reopened.close({ closeStorage: true });
    }
  });

  it("persists core documents, indexes and ORM transactions across close and reopen", async () => {
    const create = fixture();
    const first = create();
    const database = new DuraxisDatabase({ storage: first });
    const orm = new DuraxisORM({ database, entities: [User], schema: { mode: "create" } });
    await orm.initialize();
    try {
      await orm.transaction(async (manager) => {
        const users = manager.getRepository(User);
        await users.insert({ id: "a", name: "Alice" });
        await users.insert({ id: "b", name: "Bob" });
      });
      await orm.getRepository(User).update("a", { name: "Alicia" });
      expect((await database.getDocument("s3_users", "a"))?.name).toBe("Alicia");
      expect(
        (await orm.getRepository(User).find({ where: { name: "Alicia" } })).map((user) => user.id),
      ).toEqual(["a"]);
      expect(await orm.getRepository(User).delete("b")).toMatchObject({ deletedCount: 1 });
      await expect(
        orm.transaction(async (manager) => {
          await manager.getRepository(User).save({ id: "rolled-back", name: "Rollback" });
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(await orm.getRepository(User).findById("rolled-back")).toBeNull();
      expect(await database.verifyHistory()).toBeGreaterThanOrEqual(4);
    } finally {
      await orm.close();
      await database.close({ closeStorage: true });
    }
    const reopenedStorage = create();
    const reopened = new DuraxisDatabase({ storage: reopenedStorage });
    const reopenedOrm = new DuraxisORM({
      database: reopened,
      entities: [User],
      schema: { mode: "validate" },
    });
    try {
      await reopenedOrm.initialize();
      const users = reopenedOrm.getRepository(User);
      expect((await users.findById("a"))?.name).toBe("Alicia");
      expect(await users.findById("b")).toBeNull();
      expect(await users.findById("rolled-back")).toBeNull();
      expect((await users.find({ where: { name: "Alicia" } })).map((user) => user.id)).toEqual([
        "a",
      ]);
      expect(await reopened.verifyHistory()).toBeGreaterThanOrEqual(4);
      const report = await reopened.collectGarbage(reopenedStorage, {
        dryRun: true,
        olderThanMs: 0,
      });
      expect(report.dryRun).toBe(true);
      expect(report.deleted).toBe(0);
      await expect(reopened.collectGarbage(reopenedStorage, { dryRun: false })).rejects.toThrow(
        "exclusive maintenance",
      );
      expect((await users.findById("a"))?.name).toBe("Alicia");
    } finally {
      await reopenedOrm.close();
      await reopened.close({ closeStorage: true });
    }
  });

  it("allows one manifest publisher across independent driver/database instances", async () => {
    const create = fixture();
    const firstStorage = create();
    const secondStorage = create();
    const first = new DuraxisDatabase({ storage: firstStorage });
    const second = new DuraxisDatabase({ storage: secondStorage });
    try {
      await first.transaction((tx) => tx.put("counter", new TextEncoder().encode("0")));
      let arrived = 0;
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const increment = async (database: DuraxisDatabase) =>
        await database.transaction(async (tx) => {
          const value = Number(new TextDecoder().decode((await tx.get("counter"))!));
          if (++arrived == 2) release();
          await barrier;
          tx.put("counter", new TextEncoder().encode(String(value + 1)));
        });
      const results = await Promise.allSettled([increment(first), increment(second)]);
      expect(results.filter((result) => result.status == "fulfilled")).toHaveLength(1);
      const failure = results.find((result) => result.status == "rejected");
      expect(failure?.status == "rejected" && failure.reason).toBeInstanceOf(
        TransactionConflictError,
      );
      await second.transaction(async (tx) =>
        expect(new TextDecoder().decode((await tx.get("counter"))!)).toBe("1"),
      );
      expect(await first.verifyHistory()).toBe(2);
    } finally {
      await first.close({ closeStorage: true });
      await second.close({ closeStorage: true });
    }
  });
}
