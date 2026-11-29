import "reflect-metadata";
import { afterEach, expect, it, vi } from "vitest";
import {
  DuraxisDatabase,
  RecordLockManager,
  TransactionConcurrency,
  TransactionConflictError,
  ResourceExhaustedError,
} from "@duraxis/core";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { Column, Entity, PrimaryColumn, type Repository } from "@duraxis/orm";
import { DuraxisModule, InjectDuraxisRepository, Transactional } from "@duraxis/nestjs";
import { Injectable } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { S3StorageDriver } from "../index.js";
import { FakeS3, testOptions } from "./fake-s3.js";
const drivers: S3StorageDriver[] = [];
afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close()));
});
function storage() {
  const driver = new S3StorageDriver(testOptions);
  drivers.push(driver);
  return driver;
}
async function accounts() {
  const fake = new FakeS3();
  fake.install();
  const first = new DuraxisDatabase({ storage: storage() }),
    second = new DuraxisDatabase({ storage: storage() });
  await first.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await first.transaction(async (tx) => {
    for (const id of [1, 2, 3]) await tx.insertDocument("accounts", { id, balance: id });
  });
  return { fake, first, second };
}
it("grants a deterministic selector batch in one CAS and emits bounded data-free counters", async () => {
  const { fake, first, second } = await accounts();
  fake.calls.length = 0;
  await first.transaction(
    async (tx) => {
      const rows = [];
      for await (const row of tx.query({
        collection: "accounts",
        orderBy: [{ field: "$id", direction: "DESC" }],
        limit: 3,
      }))
        rows.push(row);
      expect(rows.map((row) => row.id)).toEqual([3, 2, 1]);
      expect(
        fake.calls.filter(
          (command) =>
            command instanceof PutObjectCommand &&
            command.input.Key?.endsWith("/__duraxis/v1/manifest"),
        ),
      ).toHaveLength(1);
      expect(first.getMetrics().concurrency).toMatchObject({
        acquiredLocks: 3,
        activeLocks: 3,
        activeLeases: 1,
      });
      await expect(
        second.transaction((candidate) => candidate.updateDocument("accounts", 2, { balance: 99 })),
      ).rejects.toBeInstanceOf(TransactionConflictError);
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  expect(first.getMetrics().concurrency).toMatchObject({
    acquiredLocks: 3,
    releasedLocks: 3,
    activeLocks: 0,
    activeLeases: 0,
    leaseRevocations: 1,
  });
  expect(
    Object.values(first.getMetrics().concurrency).every(
      (value) => typeof value === "number" && Number.isFinite(value) && value >= 0,
    ),
  ).toBe(true);
  await Promise.all([first.close(), second.close()]);
});
it.each(["CASCADE", "SET_NULL"] as const)(
  "protects expanded %s writes and rejects checkpoint/schema publishers during ownership",
  async (onDelete) => {
    new FakeS3().install();
    const first = new DuraxisDatabase({ storage: storage() }),
      second = new DuraxisDatabase({ storage: storage() });
    await first.defineCollections([
      { name: "parents", fields: { id: { type: "number", primary: true } }, indexes: [] },
      {
        name: "children",
        fields: {
          id: { type: "number", primary: true },
          parent: { type: "number", nullable: true },
        },
        indexes: [],
        foreignKeys: [
          {
            name: "parent",
            field: "parent",
            references: { collection: "parents", field: "$id" },
            onDelete,
          },
        ],
      },
    ]);
    await first.transaction(async (tx) => {
      await tx.insertDocument("parents", { id: 1 });
      await tx.insertDocument("children", { id: 1, parent: 1 });
    });
    await first.transaction(
      async (owner) => {
        await owner.getDocument("children", 1);
        await expect(
          second.transaction((tx) => tx.deleteDocument("parents", 1)),
        ).rejects.toBeInstanceOf(TransactionConflictError);
        await expect(second.checkpointHistory()).rejects.toThrow("ownership maintenance");
        await expect(
          second.defineCollection({
            name: "extra",
            fields: { id: { type: "number", primary: true } },
            indexes: [],
          }),
        ).rejects.toThrow("ownership maintenance");
        expect((await owner.getDocument("children", 1))!.parent).toBe(1);
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    );
    expect(await first.getDocument("parents", 1)).not.toBeNull();
    await Promise.all([first.close(), second.close()]);
  },
);
it("renews a transaction's lease once for multiple locks and reconciles a lost heartbeat response", async () => {
  const { fake, first, second } = await accounts();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  try {
    await first.transaction(
      async (tx) => {
        await tx.getDocument("accounts", 1);
        await tx.getDocument("accounts", 2);
        const manager = new RecordLockManager(drivers[0]!),
          before = await manager.load();
        const lease = await manager.tables.lease(before.head.leaseRoot, tx.id);
        let dropped = false;
        fake.after = (command) => {
          if (
            !dropped &&
            command instanceof PutObjectCommand &&
            command.input.Key?.endsWith("/__duraxis/v1/manifest")
          ) {
            dropped = true;
            throw Object.assign(new Error("heartbeat response lost"), { code: "ECONNRESET" });
          }
        };
        await vi.advanceTimersByTimeAsync(20001);
        const current = await manager.load(),
          renewed = await manager.tables.lease(current.head.leaseRoot, tx.id);
        expect(dropped).toBe(true);
        expect(renewed!.expiresAt).toBeGreaterThan(lease!.expiresAt);
        expect(renewed!.fencingToken).toBe(lease!.fencingToken);
        expect(renewed!.lockCount).toBe(2);
        expect(first.getMetrics().concurrency.leaseRenewals).toBe(1);
        manager.dispose();
        fake.after = undefined;
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    );
  } finally {
    vi.useRealTimers();
    await Promise.all([first.close(), second.close()]);
  }
});

@Entity("nest_locked_accounts")
class Account {
  @PrimaryColumn({ type: "number" }) id!: number;
  @Column({ type: "number" }) balance!: number;
}
@Injectable()
class Service {
  constructor(@InjectDuraxisRepository(Account) readonly accounts: Repository<Account>) {}
  @Transactional()
  async defaultRead(probe: () => Promise<void>) {
    const row = await this.accounts.findById(1);
    await probe();
    return row;
  }
  @Transactional({ concurrency: TransactionConcurrency.PESSIMISTIC_WRITE })
  async select() {
    return this.accounts
      .createQueryBuilder()
      .setLock("pessimistic_write")
      .setOnLocked("skip_locked")
      .orderBy("balance", "ASC")
      .limit(1)
      .getMany();
  }
}
it("retains the Nest transaction-aware QueryBuilder across locking chain methods", async () => {
  new FakeS3().install();
  const driver = storage();
  const module = await Test.createTestingModule({
    imports: [
      DuraxisModule.forRoot({ driver, entities: [Account], schema: { mode: "create" } }),
      DuraxisModule.forFeature([Account]),
    ],
    providers: [Service],
  }).compile();
  try {
    await module.init();
    const service = module.get(Service);
    await service.accounts.save({ id: 1, balance: 10 });
    const result = await service.select();
    expect(result[0]).toBeInstanceOf(Account);
    expect(result[0]!.balance).toBe(10);
  } finally {
    await module.close();
  }
});

it("preserves generated sequences and idempotency with pessimistic database defaults", async () => {
  new FakeS3().install();
  const database = new DuraxisDatabase({
    storage: storage(),
    transactions: { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  });
  await database.defineCollection({
    name: "generated",
    fields: {
      id: { type: "number", primary: true, generated: "increment" },
      serial: { type: "number", generated: "increment" },
    },
    indexes: [],
  });
  let calls = 0;
  const first = await database.transactionOnce("create", async (tx) => {
    calls++;
    return tx.insertDocument("generated", {});
  });
  expect(first.result!.id).toBe(1);
  expect(first.result!.document.serial).toBe(1);
  const duplicate = await database.transactionOnce("create", () => {
    calls++;
    throw Error("must not run");
  });
  expect(duplicate.applied).toBe(false);
  expect(calls).toBe(1);
  await expect(
    database.transaction(async (tx) => {
      await tx.insertDocument("generated", {});
      throw Error("rollback generated");
    }),
  ).rejects.toThrow("rollback generated");
  const next = await database.transaction((tx) => tx.insertDocument("generated", {}));
  expect(next.id).toBe(2);
  expect(next.document.serial).toBe(2);
  expect(await database.resolveCommitOutcome(first.transactionId)).toBe("COMMITTED");
  await database.close();
});
it("keeps cursors valid across lock-only control revisions", async () => {
  const { first, second } = await accounts();
  const query = {
    collection: "accounts",
    orderBy: [{ field: "$id", direction: "ASC" as const }],
    limit: 1,
  };
  const initial = await first.queryPage(query);
  expect(initial.rows[0]!.id).toBe(1);
  expect(initial.nextCursor).not.toBeNull();
  await second.transaction((tx) => tx.getDocument("accounts", 2), {
    concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
  });
  const next = await first.queryPage({ ...query, cursor: initial.nextCursor! });
  expect(next.rows[0]!.id).toBe(2);
  await Promise.all([first.close(), second.close()]);
});
it("migrates at the original CAS key while fencing a captured data-format publication token", async () => {
  const { fake, first, second } = await accounts();
  const driver = drivers[0]!,
    key = "__duraxis/v1/manifest";
  const current = await driver.get(key),
    envelope = JSON.parse(new TextDecoder().decode(current!.data));
  const oldBytes = new TextEncoder().encode(JSON.stringify(envelope.manifest));
  const old = await driver.put(key, oldBytes, {
    condition: { type: "if-version", version: current!.version },
  });
  expect(old.success).toBe(true);
  if (!old.success) throw new Error("Expected setup migration token");
  await second.transaction(
    async (tx) => {
      expect((await tx.getDocument("accounts", 1))!.balance).toBe(1);
      const migrated = await driver.get(key),
        head = (await new RecordLockManager(driver).load()).head;
      expect(head.format).toBe(2);
      expect(head.lockRoot).not.toBeNull();
      expect(head.dataGeneration).toBe(envelope.dataGeneration);
      expect(
        await driver.put(key, oldBytes, {
          condition: { type: "if-version", version: old.version },
        }),
      ).toMatchObject({ success: false });
      const incompatible = (bytes: Uint8Array) => {
        if (JSON.parse(new TextDecoder().decode(bytes)).format !== 1)
          throw new Error("Unsupported manifest format");
      };
      expect(() => incompatible(migrated!.data)).toThrow("Unsupported manifest format");
      await tx.updateDocument("accounts", 1, { balance: 10 });
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  expect((await first.getDocument("accounts", 1))!.balance).toBe(10);
  expect(
    fake.calls.every(
      (command) =>
        !(command instanceof PutObjectCommand) ||
        command.input.IfMatch ||
        command.input.IfNoneMatch === "*",
    ),
  ).toBe(true);
  await Promise.all([first.close(), second.close()]);
});
it("bounds WAIT and releases resources on cancellation during acquisition", async () => {
  const { fake, first, second } = await accounts();
  await first.transaction(
    async (owner) => {
      await owner.getDocument("accounts", 1);
      await expect(
        second.transaction((tx) => tx.getDocument("accounts", 1), {
          concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
          timeout: 0,
        }),
      ).rejects.toThrow("unavailable");
      const cancellation = new AbortController();
      let cancelled = false;
      fake.before = (command) => {
        if (
          !cancelled &&
          command.constructor.name === "GetObjectCommand" &&
          (command as { input: { Key?: string } }).input.Key?.endsWith("/__duraxis/v1/manifest")
        ) {
          cancelled = true;
          cancellation.abort(new Error("cancel waiting"));
        }
      };
      await expect(
        second.transaction((tx) => tx.getDocument("accounts", 1), {
          concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
          signal: cancellation.signal,
        }),
      ).rejects.toThrow();
      fake.before = undefined;
      expect(cancelled).toBe(true);
      expect(second.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  expect(second.getMetrics().concurrency.lockTimeouts).toBe(1);
  await Promise.all([first.close(), second.close()]);
});
it.each(["locks", "candidates"] as const)(
  "enforces configured %s bounds without publishing writes or leaking ownership",
  async (bound) => {
    const { first, second } = await accounts();
    const limited = new DuraxisDatabase({
      storage: storage(),
      resources: bound === "locks" ? { maxTransactionLocks: 1 } : { maxSelectionCandidates: 1 },
    });
    await expect(
      limited.transaction(
        async (tx) => {
          for await (const _row of tx.query({ collection: "accounts", limit: 2 })) {
          }
        },
        { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
      ),
    ).rejects.toBeInstanceOf(ResourceExhaustedError);
    expect(limited.getMetrics().concurrency.activeLocks).toBe(0);
    expect(limited.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
    await second.transaction(
      async (tx) => {
        await tx.getDocument("accounts", 1);
        await tx.getDocument("accounts", 2);
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, onLocked: "nowait" },
    );
    await Promise.all([first.close(), second.close(), limited.close()]);
  },
);

it("does not publish after cancellation deferred during a known-negative commit CAS", async () => {
  const { fake, first, second } = await accounts();
  const cancellation = new AbortController(),
    manager = new RecordLockManager(drivers[1]!);
  let armed = false,
    calls = 0;
  let foreign: Awaited<ReturnType<RecordLockManager["acquire"]>> | undefined;
  fake.before = async (command) => {
    if (
      armed &&
      command instanceof PutObjectCommand &&
      command.input.Key?.endsWith("/__duraxis/v1/manifest")
    ) {
      armed = false;
      foreign = await manager.acquire(manager.tables.resource("accounts", 2), undefined);
      cancellation.abort(new Error("cancel commit retry"));
    }
  };
  await expect(
    first.transaction(
      async (tx) => {
        calls++;
        await tx.updateDocument("accounts", 1, { balance: 100 });
        armed = true;
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, signal: cancellation.signal },
    ),
  ).rejects.toThrow("cancel commit retry");
  fake.before = undefined;
  expect(calls).toBe(1);
  expect((await first.getDocument("accounts", 1))!.balance).toBe(1);
  await expect(
    second.transaction((tx) => tx.updateDocument("accounts", 2, { balance: 99 })),
  ).rejects.toBeInstanceOf(TransactionConflictError);
  await manager.rollback(foreign!.identity);
  manager.dispose();
  await Promise.all([first.close(), second.close()]);
});

it("drains an in-flight heartbeat before atomic commit and coalesces additional renewal ticks", async () => {
  const { fake, first, second } = await accounts();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  let unlock!: () => void, callbackReady!: () => void;
  const gate = new Promise<void>((resolve) => {
      unlock = resolve;
    }),
    ready = new Promise<void>((resolve) => {
      callbackReady = resolve;
    });
  let renewalPuts = 0,
    finished = false;
  const operation = first
    .transaction(
      async (tx) => {
        await tx.updateDocument("accounts", 1, { balance: 10 });
        fake.before = async (command) => {
          if (
            command instanceof PutObjectCommand &&
            command.input.Key?.endsWith("/__duraxis/v1/manifest")
          ) {
            renewalPuts++;
            await gate;
          }
        };
        await vi.advanceTimersByTimeAsync(40001);
        callbackReady();
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    )
    .then(() => {
      finished = true;
    });
  try {
    await ready;
    expect(renewalPuts).toBe(1);
    expect(finished).toBe(false);
    fake.before = undefined;
    unlock();
    await operation;
    expect(first.getMetrics().concurrency.leaseRenewals).toBe(1);
    expect((await first.getDocument("accounts", 1))!.balance).toBe(10);
  } finally {
    unlock();
    vi.useRealTimers();
    await Promise.all([first.close(), second.close()]);
  }
});

it("inherits database pessimistic defaults through the Nest transaction manager", async () => {
  new FakeS3().install();
  const module = await Test.createTestingModule({
    imports: [
      DuraxisModule.forRoot({
        driver: storage(),
        entities: [Account],
        schema: { mode: "create" },
        database: { transactions: { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE } },
      }),
      DuraxisModule.forFeature([Account]),
    ],
    providers: [Service],
  }).compile();
  const other = new DuraxisDatabase({ storage: storage() });
  try {
    await module.init();
    const service = module.get(Service);
    await service.accounts.save({ id: 1, balance: 10 });
    expect(
      (await service.defaultRead(async () => {
        await expect(
          other.transaction((tx) => tx.updateDocument("nest_locked_accounts", 1, { balance: 99 })),
        ).rejects.toBeInstanceOf(TransactionConflictError);
      }))!.balance,
    ).toBe(10);
  } finally {
    await module.close();
    await other.close();
  }
});

it("reuses verified immutable bytes across point readers without exposing mutable cache buffers", async () => {
  const { fake, first, second } = await accounts();
  const { recordKey } = await import("@duraxis/core");
  fake.calls.length = 0;
  await first.transaction(async (tx) => {
    const bytes = (await tx.get(recordKey("accounts", 1)))!;
    bytes.fill(0);
    expect((await tx.getDocument("accounts", 1))!.balance).toBe(1);
    await tx.updateDocument("accounts", 1, { balance: 10 });
    expect(
      fake.calls.filter(
        (command) =>
          command.constructor.name === "GetObjectCommand" &&
          (command as { input: { Key?: string } }).input.Key?.includes("/__duraxis/v1/objects/"),
      ),
    ).toHaveLength(1);
  });
  expect((await first.getDocument("accounts", 1))!.balance).toBe(10);
  await Promise.all([first.close(), second.close()]);
});

it("counts a no-op pessimistic context without opening a snapshot or creating ownership", async () => {
  const fake = new FakeS3();
  fake.install();
  const database = new DuraxisDatabase({ storage: storage() });
  expect(
    await database.transaction(() => 42, { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE }),
  ).toBe(42);
  expect(fake.calls).toHaveLength(0);
  expect(database.getMetrics()).toMatchObject({
    transactionsStarted: 1,
    transactionsCommitted: 1,
    concurrency: { activeLocks: 0, activeLeases: 0 },
  });
  await database.close();
});
it.each(["collection", "type"] as const)(
  "rejects an invalid record %s before publishing a grant",
  async (invalid) => {
    const { first, second } = await accounts();
    const manager = new RecordLockManager(drivers[0]!);
    await expect(
      first.transaction(
        (tx) =>
          tx.getDocument(
            invalid === "collection" ? "missing" : "accounts",
            invalid === "type" ? "1" : 1,
          ),
        { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
      ),
    ).rejects.toThrow();
    expect((await manager.load()).head.fencingSequence).toBe("0");
    manager.dispose();
    await Promise.all([first.close(), second.close()]);
  },
);

it.each(["existing", "initial"] as const)(
  "fences a delayed acquisition after an unknown response with an %s head",
  async (layout) => {
    const fake = new FakeS3();
    fake.install();
    const first = new DuraxisDatabase({ storage: storage() }),
      second = new DuraxisDatabase({ storage: storage() });
    if (layout === "existing") {
      await first.defineCollection({
        name: "accounts",
        fields: { id: { type: "number", primary: true } },
        indexes: [],
      });
      await first.transaction((tx) => tx.insertDocument("accounts", { id: 1 }));
    }
    let physicalId = "",
      delayed!: () => Promise<unknown>,
      armed = true;
    fake.before = (command) => {
      if (
        armed &&
        command instanceof PutObjectCommand &&
        command.input.Key?.endsWith("/__duraxis/v1/manifest")
      ) {
        armed = false;
        delayed = () => fake.send(command);
        throw Object.assign(new Error("request delayed beyond failed response"), {
          code: "ECONNRESET",
        });
      }
    };
    await expect(
      first.transaction(
        async (tx) => {
          physicalId = tx.id;
          if (layout === "existing") await tx.getDocument("accounts", 1);
          else await tx.getMetadata("uncertain");
        },
        { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
      ),
    ).rejects.toThrow();
    fake.before = undefined;
    expect(delayed).toBeTypeOf("function");
    await expect(delayed()).rejects.toMatchObject({ $metadata: { httpStatusCode: 412 } });
    expect(await second.resolveCommitOutcome(physicalId)).toBe("NOT_COMMITTED");
    if (layout === "existing")
      await second.transaction((tx) => tx.getDocument("accounts", 1), {
        concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
        onLocked: "nowait",
      });
    await Promise.all([first.close(), second.close()]);
  },
);

it("rejects custom operators before opening a pessimistic snapshot instead of ignoring them", async () => {
  const fake = new FakeS3();
  fake.install();
  const database = new DuraxisDatabase({ storage: storage() });
  let executed = false;
  const source = {
    name: "Custom",
    async *execute() {
      executed = true;
      yield { id: 1, document: { balance: 999 } };
    },
  };
  await database.transaction(
    async (tx) => {
      expect(() => tx.query({ collection: "accounts" }, source)).toThrow(
        "Explicit query operators",
      );
      await expect(tx.queryPage({ collection: "accounts" }, source)).rejects.toThrow(
        "Explicit query operators",
      );
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  expect(executed).toBe(false);
  expect(fake.calls).toHaveLength(0);
  await database.close();
});
