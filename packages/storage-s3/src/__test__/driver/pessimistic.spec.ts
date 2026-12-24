import { ResourceExhaustedError } from "@duraxis/core";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { CommitOutcomeUnknownError } from "@duraxis/core";
import { RecordLockManager } from "@duraxis/core";
import { it, expect, afterEach, vi } from "vitest";
import { DuraxisDatabase, TransactionConcurrency, TransactionConflictError } from "@duraxis/core";
import { S3StorageDriver } from "../../index.js";
import { FakeS3, testOptions } from "./fake-s3.js";
const drivers: S3StorageDriver[] = [];
afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close()));
});
it("protects point reads across independent S3 clients and atomically releases ownership on commit and rollback", async () => {
  new FakeS3().install();
  const driver = () => {
    const value = new S3StorageDriver(testOptions);
    drivers.push(value);
    return value;
  };
  const first = new DuraxisDatabase({ storage: driver() }),
    second = new DuraxisDatabase({ storage: driver() });
  await first.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await first.transaction((tx) => tx.insertDocument("accounts", { id: 1, balance: 10 }));
  let ready!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = first.transaction(
    async (tx) => {
      const row = await tx.getDocument("accounts", 1);
      ready();
      await gate;
      await tx.updateDocument("accounts", 1, { balance: (row!.balance as number) + 5 });
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  await started;
  await expect(
    second.transaction((tx) => tx.updateDocument("accounts", 1, { balance: 999 })),
  ).rejects.toBeInstanceOf(TransactionConflictError);
  await expect(
    second.transaction((tx) => tx.getDocument("accounts", 1), {
      concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
      onLocked: "nowait",
    }),
  ).rejects.toThrow("unavailable");
  release();
  await pending;
  await second.transaction(
    async (tx) => {
      expect((await tx.getDocument("accounts", 1))!.balance).toBe(15);
      await tx.updateDocument("accounts", 1, { balance: 20 });
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  await expect(
    first.transaction(
      async (tx) => {
        await tx.updateDocument("accounts", 1, { balance: 100 });
        throw Error("rollback");
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    ),
  ).rejects.toThrow("rollback");
  await second.transaction(
    async (tx) => {
      expect((await tx.getDocument("accounts", 1))!.balance).toBe(20);
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  await first.verifyIntegrity();
  await Promise.all([first.close(), second.close()]);
});

it("waits for release and reads the newly committed protected value", async () => {
  new FakeS3().install();
  const driversHere = [new S3StorageDriver(testOptions), new S3StorageDriver(testOptions)];
  drivers.push(...driversHere);
  const [first, second] = driversHere.map((storage) => new DuraxisDatabase({ storage }));
  await first.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await first.transaction((tx) => tx.insertDocument("accounts", { id: 1, balance: 10 }));
  let ready!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = first.transaction(
    async (tx) => {
      await tx.getDocument("accounts", 1);
      ready();
      await gate;
      await tx.updateDocument("accounts", 1, { balance: 11 });
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  await started;
  const waiting = second.transaction(async (tx) => (await tx.getDocument("accounts", 1))!.balance, {
    concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
    timeout: 2000,
  });
  release();
  await pending;
  expect(await waiting).toBe(11);
  await Promise.all([first.close(), second.close()]);
});

it.each([false, true])(
  "rebases independent protected records (advance=%s)",
  async (snapshotAdvancement) => {
    new FakeS3().install();
    const [first, second] = [0, 1].map(() => {
      const storage = new S3StorageDriver(testOptions);
      drivers.push(storage);
      return new DuraxisDatabase({ storage });
    });
    await first.defineCollection({
      name: "accounts",
      fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
      indexes: [],
    });
    await first.transaction(async (tx) => {
      await tx.insertDocument("accounts", { id: 1, balance: 10 });
      await tx.insertDocument("accounts", { id: 2, balance: 20 });
    });
    let ready!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = first.transaction(
      async (tx) => {
        await tx.getDocument("accounts", 1);
        ready();
        await gate;
        await tx.updateDocument("accounts", 1, { balance: 11 });
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, snapshotAdvancement },
    );
    await started;
    await second.transaction((tx) => tx.updateDocument("accounts", 2, { balance: 21 }), {
      concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
    });
    release();
    await pending;
    expect((await first.getDocument("accounts", 1))!.balance).toBe(11);
    expect((await second.getDocument("accounts", 2))!.balance).toBe(21);
    await Promise.all([first.close(), second.close()]);
  },
);

it("reconciles lost acquisition and commit responses without granting stale ownership", async () => {
  const fake = new FakeS3();
  fake.install();
  const storage = new S3StorageDriver(testOptions);
  drivers.push(storage);
  const database = new DuraxisDatabase({ storage });
  await database.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await database.transaction((tx) => tx.insertDocument("accounts", { id: 1, balance: 10 }));
  let armed = true;
  fake.after = (command) => {
    if (
      armed &&
      command instanceof PutObjectCommand &&
      command.input.Key?.endsWith("/__duraxis/v1/manifest")
    ) {
      armed = false;
      throw Object.assign(Error("response lost"), { code: "ECONNRESET" });
    }
  };
  let failure: CommitOutcomeUnknownError | undefined;
  try {
    await database.transaction(
      async (tx) => {
        expect((await tx.getDocument("accounts", 1))!.balance).toBe(10);
        await tx.updateDocument("accounts", 1, { balance: 11 });
        armed = true;
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    );
  } catch (error) {
    if (!(error instanceof CommitOutcomeUnknownError)) throw error;
    failure = error;
  }
  expect(failure).toBeInstanceOf(CommitOutcomeUnknownError);
  expect(await database.getCommitStatus(failure!.transactionId)).toBe("committed");
  expect((await database.getDocument("accounts", 1))!.balance).toBe(11);
  await database.transaction((tx) => tx.getDocument("accounts", 1), {
    concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
    onLocked: "nowait",
  });
  await database.close();
});
it("revokes expired ownership under an explicit clock-skew assumption and fences the stale owner", async () => {
  const fake = new FakeS3();
  fake.install();
  const storage = new S3StorageDriver(testOptions),
    other = new S3StorageDriver(testOptions);
  drivers.push(storage, other);
  const first = new RecordLockManager(storage),
    second = new RecordLockManager(other);
  const resource = first.tables.resource("accounts", 1);
  const before = await first.acquire(resource, undefined, { onLocked: "nowait" });
  const original = (await first.load()).head;
  let renewalLost = true;
  fake.after = (command) => {
    if (
      renewalLost &&
      command instanceof PutObjectCommand &&
      command.input.Key?.endsWith("/__duraxis/v1/manifest")
    ) {
      renewalLost = false;
      throw Object.assign(Error("renewal response lost"), { code: "ECONNRESET" });
    }
  };
  await first.renew(before.identity);
  const renewed = (await first.load()).head;
  expect(renewed.dataGeneration).toBe(original.dataGeneration);
  expect(renewed.fencingSequence).toBe(original.fencingSequence);
  await first.validate(renewed, before.identity);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 90000);
  try {
    const after = await second.acquire(resource, undefined, {
      onLocked: "nowait",
      recoveryClockSkewMs: 1000,
    });
    expect(BigInt(after.identity.fencingToken)).toBeGreaterThan(
      BigInt(before.identity.fencingToken),
    );
    const current = await second.load();
    await expect(first.validate(current.head, before.identity)).rejects.toThrow("lease lost");
    await expect(first.renew(before.identity)).rejects.toThrow("lease lost");
    await first.rollback(before.identity);
    await second.validate((await second.load()).head, after.identity);
    await second.rollback(after.identity);
  } finally {
    clock.mockRestore();
  }
});

it.each([TransactionConcurrency.OPTIMISTIC, TransactionConcurrency.PESSIMISTIC_WRITE])(
  "benchmarks independent updates through four S3 clients (%s)",
  async (concurrency) => {
    const fake = new FakeS3();
    fake.install();
    const databases = Array.from({ length: 4 }, () => {
      const storage = new S3StorageDriver(testOptions);
      drivers.push(storage);
      return new DuraxisDatabase({ storage });
    });
    await databases[0]!.defineCollection({
      name: "accounts",
      fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
      indexes: [],
    });
    await databases[0]!.transaction(async (tx) => {
      for (let id = 0; id < 4; id++) await tx.insertDocument("accounts", { id, balance: 0 });
    });
    let commits = 0;
    const latencies: number[] = [];
    const started = performance.now();
    for (let round = 0; round < 10; round++) {
      let arrived = 0,
        release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await Promise.all(
        databases.map(async (database, id) => {
          const before = performance.now();
          await database.transaction(
            async (tx) => {
              const record = await tx.getDocument("accounts", id);
              if (++arrived === 4) release();
              await gate;
              await tx.updateDocument("accounts", id, { balance: (record!.balance as number) + 1 });
            },
            { concurrency, snapshotAdvancement: true },
          );
          commits++;
          latencies.push(performance.now() - before);
        }),
      );
    }
    expect(commits).toBe(40);
    for (let id = 0; id < 4; id++)
      expect((await databases[0]!.getDocument("accounts", id))!.balance).toBe(10);
    latencies.sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        benchmark: "independent FakeS3",
        concurrency,
        transferred: drivers.reduce(
          (result, driver) => {
            const metrics = driver.getMetrics();
            result.bytesRead += metrics.bytesRead;
            result.bytesWritten += metrics.bytesWritten;
            return result;
          },
          { bytesRead: 0, bytesWritten: 0 },
        ),
        clients: 4,
        rounds: 10,
        commits,
        elapsedMs: performance.now() - started,
        p50: latencies[19],
        p95: latencies[37],
        p99: latencies[39],
        requests: fake.calls.reduce<Record<string, number>>((counts, command) => {
          const name = command.constructor.name;
          counts[name] = (counts[name] ?? 0) + 1;
          return counts;
        }, {}),
      }),
    );
    const ownershipBefore = await new RecordLockManager(drivers[0]!).load();
    await databases[0]!.checkpointHistory();
    const ownershipAfter = await new RecordLockManager(drivers[0]!).load();
    expect(ownershipAfter.head.lockRoot).toBe(ownershipBefore.head.lockRoot);
    expect(ownershipAfter.head.leaseRoot).toBe(ownershipBefore.head.leaseRoot);
    expect(ownershipAfter.head.fencingSequence).toBe(ownershipBefore.head.fencingSequence);
    const callsBeforeGc = fake.calls.length;
    await expect(databases[0]!.collectGarbage(drivers[0]!, { dryRun: false })).rejects.toThrow(
      "exclusive maintenance",
    );
    expect(fake.calls).toHaveLength(callsBeforeGc);
    await expect(
      databases[0]!.collectGarbage(drivers[0]!, { dryRun: false, exclusiveMaintenance: true }),
    ).rejects.toThrow("verified single-owner");
    expect(fake.calls).toHaveLength(callsBeforeGc);
    await databases[0]!.verifyIntegrity();
    await Promise.all(databases.map((database) => database.close()));
  },
);

it("reconciles a lost read-only unlock response without advancing the data generation", async () => {
  const fake = new FakeS3();
  fake.install();
  const storage = new S3StorageDriver(testOptions);
  drivers.push(storage);
  const database = new DuraxisDatabase({ storage });
  await database.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true } },
    indexes: [],
  });
  await database.transaction((tx) => tx.insertDocument("accounts", { id: 1 }));
  const locks = new RecordLockManager(storage);
  const generation = (await locks.load()).head.dataGeneration;
  let armed = false;
  fake.after = (command) => {
    if (
      armed &&
      command instanceof PutObjectCommand &&
      command.input.Key?.endsWith("/__duraxis/v1/manifest")
    ) {
      armed = false;
      throw Object.assign(Error("unlock response lost"), { code: "ECONNRESET" });
    }
  };
  let failure: CommitOutcomeUnknownError | undefined;
  try {
    await database.transaction(
      async (tx) => {
        await tx.getDocument("accounts", 1);
        armed = true;
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    );
  } catch (error) {
    if (!(error instanceof CommitOutcomeUnknownError)) throw error;
    failure = error;
  }
  expect(failure).toBeInstanceOf(CommitOutcomeUnknownError);
  expect(await database.getCommitStatus(failure!.transactionId)).toBe("committed");
  expect(await database.resolveCommitOutcome(failure!.transactionId)).toBe("COMMITTED");
  expect((await locks.load()).head.dataGeneration).toBe(generation);
  await database.close();
});

it("initializes lazily, acquires before protected reads and locks absent identities", async () => {
  const fake = new FakeS3();
  fake.install();
  const storage = new S3StorageDriver(testOptions),
    other = new S3StorageDriver(testOptions);
  drivers.push(storage, other);
  const first = new DuraxisDatabase({ storage }),
    second = new DuraxisDatabase({ storage: other });
  await first.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true } },
    indexes: [],
  });
  await first.transaction((tx) => tx.insertDocument("accounts", { id: 1 }));
  fake.calls.length = 0;
  await first.transaction(
    async (tx) => {
      const physicalId = tx.id;
      expect(tx.state).toBe("INITIALIZED");
      expect(physicalId).toMatch(/^[0-9a-f-]{36}$/);
      expect(fake.calls).toHaveLength(0);
      await tx.getDocument("accounts", 1);
      expect(tx.state).toBe("ACTIVE");
      expect(tx.id).toBe(physicalId);
      const grant = fake.calls.findIndex(
        (command) =>
          command instanceof PutObjectCommand &&
          command.input.Key?.endsWith("/__duraxis/v1/manifest"),
      );
      const dataRead = fake.calls.findIndex(
        (command) =>
          command.constructor.name === "GetObjectCommand" &&
          (command as { input: { Key?: string } }).input.Key?.includes("/__duraxis/v1/objects/"),
      );
      expect(grant).toBeGreaterThanOrEqual(0);
      expect(dataRead).toBeGreaterThan(grant);
      expect(await tx.getDocument("accounts", 42)).toBeNull();
      await expect(
        second.transaction((candidate) => candidate.insertDocument("accounts", { id: 42 })),
      ).rejects.toBeInstanceOf(TransactionConflictError);
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  await second.transaction((tx) => tx.insertDocument("accounts", { id: 42 }));
  await Promise.all([first.close(), second.close()]);
});

it.each([false, true])(
  "validates dynamic locking against a changed data generation (advance=%s)",
  async (snapshotAdvancement) => {
    new FakeS3().install();
    const databases = [0, 1].map(() => {
      const storage = new S3StorageDriver(testOptions);
      drivers.push(storage);
      return new DuraxisDatabase({ storage });
    });
    const [first, second] = databases as [DuraxisDatabase, DuraxisDatabase];
    await first.defineCollection({
      name: "accounts",
      fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
      indexes: [],
    });
    await first.transaction(async (tx) => {
      await tx.insertDocument("accounts", { id: 1, balance: 10 });
      await tx.insertDocument("accounts", { id: 2, balance: 20 });
    });
    const operation = first.transaction(
      async (tx) => {
        const source = await tx.getDocument("accounts", 1);
        await second.transaction((candidate) =>
          candidate.updateDocument("accounts", 2, { balance: 21 }),
        );
        const destination = await tx.getDocument("accounts", 2);
        expect(destination!.balance).toBe(21);
        await tx.updateDocument("accounts", 1, { balance: (source!.balance as number) - 1 });
        await tx.updateDocument("accounts", 2, { balance: (destination!.balance as number) + 1 });
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, snapshotAdvancement },
    );
    if (snapshotAdvancement) await operation;
    else await expect(operation).rejects.toBeInstanceOf(TransactionConflictError);
    expect((await first.getDocument("accounts", 1))!.balance).toBe(snapshotAdvancement ? 9 : 10);
    expect((await first.getDocument("accounts", 2))!.balance).toBe(snapshotAdvancement ? 22 : 21);
    await Promise.all(databases.map((database) => database.close()));
  },
);

it("does not execute a callback or capture data when cancelled before lazy initialization", async () => {
  const fake = new FakeS3();
  fake.install();
  const storage = new S3StorageDriver(testOptions);
  drivers.push(storage);
  const database = new DuraxisDatabase({ storage });
  const cancellation = new AbortController();
  cancellation.abort(new Error("already cancelled"));
  let called = false;
  await expect(
    database.transaction(
      () => {
        called = true;
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, signal: cancellation.signal },
    ),
  ).rejects.toThrow("already cancelled");
  expect(called).toBe(false);
  expect(fake.calls).toHaveLength(0);
  await database.close();
});

it("reconciles a lost rollback response and persists a known aborted outcome", async () => {
  const fake = new FakeS3();
  fake.install();
  const storage = new S3StorageDriver(testOptions),
    other = new S3StorageDriver(testOptions);
  drivers.push(storage, other);
  const first = new DuraxisDatabase({ storage }),
    second = new DuraxisDatabase({ storage: other });
  await first.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await first.transaction((tx) => tx.insertDocument("accounts", { id: 1, balance: 10 }));
  let abortedId: string | undefined,
    armed = false;
  fake.after = (command) => {
    if (
      armed &&
      command instanceof PutObjectCommand &&
      command.input.Key?.endsWith("/__duraxis/v1/manifest")
    ) {
      armed = false;
      throw Object.assign(Error("rollback response lost"), { code: "ECONNRESET" });
    }
  };
  await expect(
    first.transaction(
      async (tx) => {
        await tx.updateDocument("accounts", 1, { balance: 999 });
        const manager = new RecordLockManager(storage),
          { head } = await manager.load();
        abortedId = (await manager.tables.lock(
          head.lockRoot,
          manager.tables.resource("accounts", 1),
        ))!.ownerId;
        armed = true;
        throw new Error("business rollback");
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    ),
  ).rejects.toThrow("business rollback");
  expect(await second.resolveCommitOutcome(abortedId!)).toBe("NOT_COMMITTED");
  await second.transaction(
    async (tx) => {
      expect((await tx.getDocument("accounts", 1))!.balance).toBe(10);
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, onLocked: "nowait" },
  );
  await Promise.all([first.close(), second.close()]);
});

it("prevents dynamic two-owner deadlocks without replaying either callback", async () => {
  new FakeS3().install();
  const databases = [0, 1].map(() => {
    const storage = new S3StorageDriver(testOptions);
    drivers.push(storage);
    return new DuraxisDatabase({ storage });
  });
  const [first, second] = databases as [DuraxisDatabase, DuraxisDatabase];
  await first.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await first.transaction(async (tx) => {
    await tx.insertDocument("accounts", { id: 1, balance: 10 });
    await tx.insertDocument("accounts", { id: 2, balance: 20 });
  });
  let olderReady!: () => void, youngerReady!: () => void;
  const olderStarted = new Promise<void>((resolve) => {
    olderReady = resolve;
  });
  const youngerStarted = new Promise<void>((resolve) => {
    youngerReady = resolve;
  });
  let olderCalls = 0,
    youngerCalls = 0;
  const older = first.transaction(
    async (tx) => {
      olderCalls++;
      await tx.getDocument("accounts", 1);
      olderReady();
      await youngerStarted;
      await tx.getDocument("accounts", 2);
      await tx.updateDocument("accounts", 1, { balance: 9 });
      await tx.updateDocument("accounts", 2, { balance: 21 });
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  await olderStarted;
  const younger = second.transaction(
    async (tx) => {
      youngerCalls++;
      await tx.getDocument("accounts", 2);
      youngerReady();
      try {
        await tx.getDocument("accounts", 1);
      } catch {
        return "caught";
      }
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  await expect(younger).rejects.toThrow("Wait-Die");
  await older;
  expect(olderCalls).toBe(1);
  expect(youngerCalls).toBe(1);
  expect((await first.getDocument("accounts", 1))!.balance).toBe(9);
  expect((await first.getDocument("accounts", 2))!.balance).toBe(21);
  await Promise.all(databases.map((database) => database.close()));
});

it("does not require another storage request after atomic commit and logical release", async () => {
  const fake = new FakeS3();
  fake.install();
  const storage = new S3StorageDriver(testOptions);
  drivers.push(storage);
  const database = new DuraxisDatabase({ storage });
  await database.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await database.transaction((tx) => tx.insertDocument("accounts", { id: 1, balance: 10 }));
  let committed = false;
  fake.after = (command) => {
    if (
      committed &&
      command instanceof PutObjectCommand &&
      command.input.Key?.endsWith("/__duraxis/v1/manifest")
    ) {
      fake.before = () => {
        throw new Error("Unexpected post-commit storage request");
      };
    }
  };
  await database.transaction(
    async (tx) => {
      await tx.updateDocument("accounts", 1, { balance: 11 });
      committed = true;
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  fake.before = undefined;
  fake.after = undefined;
  expect((await database.getDocument("accounts", 1))!.balance).toBe(11);
  await database.close();
});

it.each(["database", "transaction"] as const)(
  "cleans initialization failures under %s resource budgets",
  async (budget) => {
    new FakeS3().install();
    const storage = new S3StorageDriver(testOptions),
      smallStorage = new S3StorageDriver(testOptions);
    drivers.push(storage, smallStorage);
    const normal = new DuraxisDatabase({ storage });
    await normal.defineCollection({
      name: "accounts",
      fields: { id: { type: "number", primary: true } },
      indexes: [],
    });
    await normal.transaction((tx) => tx.insertDocument("accounts", { id: 1 }));
    const limited = new DuraxisDatabase({
      storage: smallStorage,
      resources:
        budget === "database"
          ? { maxDatabaseWorkingBytes: 3000 }
          : { maxTransactionWorkingBytes: 1 },
    });
    await expect(
      limited.transaction(
        async (tx) => {
          try {
            await tx.getDocument("accounts", 1);
          } catch {}
          return "caught";
        },
        { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
      ),
    ).rejects.toBeInstanceOf(ResourceExhaustedError);
    expect((await new RecordLockManager(storage).load()).head.fencingSequence).toBe("0");
    expect(limited.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
    await normal.transaction(
      async (tx) => {
        expect(await tx.getDocument("accounts", 1)).toEqual({});
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, onLocked: "nowait" },
    );
    await Promise.all([normal.close(), limited.close()]);
  },
);

it.each([
  { snapshotAdvancement: "false" },
  { onLocked: "skip_locked" },
  { timeout: -1 },
  { recoveryClockSkewMs: -1 },
])("rejects unsupported lock configuration before executing a callback (%j)", async (invalid) => {
  const fake = new FakeS3();
  fake.install();
  const storage = new S3StorageDriver(testOptions);
  drivers.push(storage);
  const database = new DuraxisDatabase({ storage });
  let called = false;
  await expect(
    database.transaction(
      () => {
        called = true;
      },
      { ...invalid, concurrency: TransactionConcurrency.PESSIMISTIC_WRITE } as never,
    ),
  ).rejects.toThrow();
  expect(called).toBe(false);
  expect(fake.calls).toHaveLength(0);
  await database.close();
});

it("drains pessimistic ownership before closing storage during shutdown", async () => {
  new FakeS3().install();
  const storage = new S3StorageDriver(testOptions),
    other = new S3StorageDriver(testOptions);
  drivers.push(storage, other);
  const first = new DuraxisDatabase({ storage }),
    second = new DuraxisDatabase({ storage: other });
  await first.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true } },
    indexes: [],
  });
  await first.transaction((tx) => tx.insertDocument("accounts", { id: 1 }));
  let ready!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = first.transaction(
    async (tx) => {
      await tx.getDocument("accounts", 1);
      ready();
      await gate;
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  await started;
  const rejected = expect(pending).rejects.toThrow("shutting down");
  try {
    await first.close({ closeStorage: true });
    await rejected;
    await second.transaction(
      async (tx) => {
        expect(await tx.getDocument("accounts", 1)).toEqual({});
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, onLocked: "nowait" },
    );
  } finally {
    release();
    await second.close();
  }
});

it("copies mutable Date identities before queuing a protected access", async () => {
  new FakeS3().install();
  const clients = [new S3StorageDriver(testOptions), new S3StorageDriver(testOptions)];
  drivers.push(...clients);
  const [first, second] = clients.map((storage) => new DuraxisDatabase({ storage }));
  await first!.defineCollection({
    name: "events",
    fields: { id: { type: "date", primary: true }, value: { type: "number" } },
    indexes: [],
  });
  const original = new Date("2026-01-01T00:00:00.000Z"),
    other = new Date("2026-01-02T00:00:00.000Z");
  await first!.transaction(async (tx) => {
    await tx.insertDocument("events", { id: original, value: 1 });
    await tx.insertDocument("events", { id: other, value: 2 });
  });
  await first!.transaction(
    async (tx) => {
      const supplied = new Date(original);
      const pending = tx.getDocument("events", supplied);
      supplied.setTime(other.getTime());
      expect((await pending)!.value).toBe(1);
      await expect(
        second!.transaction((candidate) =>
          candidate.updateDocument("events", original, { value: 9 }),
        ),
      ).rejects.toBeInstanceOf(TransactionConflictError);
      await second!.transaction((candidate) =>
        candidate.updateDocument("events", other, { value: 3 }),
      );
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  await Promise.all([first!.close(), second!.close()]);
});

it("does not start a queued lazy callback after shutdown", async () => {
  const fake = new FakeS3();
  fake.install();
  const storage = new S3StorageDriver(testOptions);
  drivers.push(storage);
  const database = new DuraxisDatabase({ storage });
  let called = false;
  const pending = database.transaction(
    () => {
      called = true;
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  const closing = database.close();
  await expect(pending).rejects.toThrow();
  await closing;
  expect(called).toBe(false);
  expect(fake.calls).toHaveLength(0);
});

it("locks an unchanged late record without advancing a fixed application snapshot", async () => {
  new FakeS3().install();
  const clients = [new S3StorageDriver(testOptions), new S3StorageDriver(testOptions)];
  drivers.push(...clients);
  const [first, second] = clients.map((storage) => new DuraxisDatabase({ storage }));
  await first!.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await first!.transaction(async (tx) => {
    for (const id of [1, 2, 3]) await tx.insertDocument("accounts", { id, balance: 10 });
  });
  await first!.transaction(
    async (tx) => {
      expect((await tx.getDocument("accounts", 1))!.balance).toBe(10);
      await second!.transaction((candidate) =>
        candidate.updateDocument("accounts", 3, { balance: 30 }),
      );
      expect((await tx.getDocument("accounts", 2))!.balance).toBe(10);
      await tx.updateDocument("accounts", 1, { balance: 9 });
      await tx.updateDocument("accounts", 2, { balance: 11 });
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  expect((await first!.getDocument("accounts", 3))!.balance).toBe(30);
  await Promise.all([first!.close(), second!.close()]);
});

it("selects and protects secondary-query results with SKIP_LOCKED ordering and limits", async () => {
  new FakeS3().install();
  const clients = [new S3StorageDriver(testOptions), new S3StorageDriver(testOptions)];
  drivers.push(...clients);
  const [first, second] = clients.map((storage) => new DuraxisDatabase({ storage }));
  await first!.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [{ name: "balance", unique: false, fields: [{ field: "balance", order: "ASC" }] }],
  });
  await first!.transaction(async (tx) => {
    for (const id of [1, 2, 3, 4]) await tx.insertDocument("accounts", { id, balance: id });
  });
  await first!.transaction(
    async (owner) => {
      await owner.getDocument("accounts", 1);
      await second!.transaction(
        async (tx) => {
          const rows = [];
          for await (const row of tx.query({
            collection: "accounts",
            where: { type: "comparison", field: "balance", operator: "gt", value: 0 },
            orderBy: [{ field: "balance", direction: "ASC" }],
            limit: 2,
            projection: ["balance"],
            lock: { mode: "pessimistic_write", onLocked: "skip_locked" },
          }))
            rows.push(row);
          expect(rows.map((row) => row.id)).toEqual([2, 3]);
          expect(rows.map((row) => row.document.balance)).toEqual([2, 3]);
          await expect(
            first!.transaction((candidate) =>
              candidate.updateDocument("accounts", 2, { balance: 99 }),
            ),
          ).rejects.toBeInstanceOf(TransactionConflictError);
          await tx.updateDocument("accounts", 2, { balance: 20 });
        },
        { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
      );
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  expect((await first!.getDocument("accounts", 2))!.balance).toBe(20);
  await Promise.all([first!.close(), second!.close()]);
});

it("revalidates a secondary selector after waiting without returning a provisional value", async () => {
  const fake = new FakeS3();
  fake.install();
  const clients = [new S3StorageDriver(testOptions), new S3StorageDriver(testOptions)];
  drivers.push(...clients);
  const [first, second] = clients.map((storage) => new DuraxisDatabase({ storage }));
  await first!.defineCollection({
    name: "users",
    fields: { id: { type: "number", primary: true }, email: { type: "string" } },
    indexes: [{ name: "email", fields: [{ field: "email", order: "ASC" }], unique: true }],
  });
  await first!.transaction((tx) => tx.insertDocument("users", { id: 1, email: "old" }));
  let release!: () => void, ready!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      ready = resolve;
    });
  const owner = first!.transaction(
    async (tx) => {
      await tx.getDocument("users", 1);
      ready();
      await gate;
      await tx.updateDocument("users", 1, { email: "new" });
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  await started;
  // Waiting selector has discovered id=1 before release, but may only return a protected match.

  let discovered!: () => void;
  const discovery = new Promise<void>((resolve) => {
    discovered = resolve;
  });
  fake.after = (command) => {
    if (
      command.constructor.name === "GetObjectCommand" &&
      (command as { input: { Key?: string } }).input.Key?.includes("/__duraxis/v1/objects/")
    )
      discovered();
  };
  let callbacks = 0;
  const selector = second!.transaction(
    async (tx) => {
      callbacks++;
      const rows = [];
      for await (const row of tx.query({
        collection: "users",
        where: { type: "comparison", field: "email", operator: "eq", value: "old" },
        limit: 1,
      }))
        rows.push(row);
      return rows;
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  // Independent transport must reach the provisional object read before the owner commits.
  await discovery;
  release();
  await owner;
  expect(await selector).toEqual([]);
  expect(callbacks).toBe(1);

  await Promise.all([first!.close(), second!.close()]);
});

it("preserves absence dependencies for empty protected selections", async () => {
  new FakeS3().install();
  const clients = [new S3StorageDriver(testOptions), new S3StorageDriver(testOptions)];
  drivers.push(...clients);
  const [first, second] = clients.map((storage) => new DuraxisDatabase({ storage }));
  await first!.defineCollection({
    name: "users",
    fields: { id: { type: "number", primary: true }, name: { type: "string" } },
    indexes: [],
  });
  await first!.transaction((tx) => tx.insertDocument("users", { id: 1, name: "one" }));
  await expect(
    first!.transaction(
      async (tx) => {
        const rows = [];
        for await (const row of tx.query({
          collection: "users",
          where: { type: "comparison", field: "name", operator: "eq", value: "missing" },
        }))
          rows.push(row);
        expect(rows).toEqual([]);
        await second!.transaction((candidate) =>
          candidate.insertDocument("users", { id: 2, name: "missing" }),
        );
        await tx.updateDocument("users", 1, { name: "changed" });
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    ),
  ).rejects.toBeInstanceOf(TransactionConflictError);
  expect((await first!.getDocument("users", 1))!.name).toBe("one");
  await Promise.all([first!.close(), second!.close()]);
});

it("locks supplied insert and upsert identities and preserves their generated fields", async () => {
  new FakeS3().install();
  const storage = new S3StorageDriver(testOptions);
  drivers.push(storage);
  const database = new DuraxisDatabase({ storage });
  await database.defineCollection({
    name: "users",
    fields: { id: { type: "number", primary: true }, name: { type: "string", default: "default" } },
    indexes: [],
  });
  await database.transaction(
    async (tx) => {
      expect((await tx.insertDocument("users", { id: 1 })).document.name).toBe("default");
      expect((await tx.upsertDocument("users", { id: 1, name: "updated" })).document.name).toBe(
        "updated",
      );
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  expect((await database.getDocument("users", 1))!.name).toBe("updated");
  await database.close();
});
