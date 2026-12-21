import { afterEach, expect, it } from "vitest";
import { DuraxisDatabase, TransactionConcurrency, TransactionConflictError } from "@duraxis/core";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { S3StorageDriver } from "../../index.js";
import { FakeS3, testOptions } from "./fake-s3.js";
const drivers: S3StorageDriver[] = [];
afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close()));
});
function metrics(fake: FakeS3, label: string, commits: number, started: number) {
  const requests = fake.calls.reduce<Record<string, number>>((counts, command) => {
    counts[command.constructor.name] = (counts[command.constructor.name] ?? 0) + 1;
    return counts;
  }, {});
  console.log(
    JSON.stringify({
      benchmark: label,
      commits,
      elapsedMs: performance.now() - started,
      requests,
      requestsPerCommit: Object.values(requests).reduce((sum, count) => sum + count, 0) / commits,
      transferred: drivers
        .map((driver) => driver.getMetrics())
        .reduce(
          (sum, metric) => ({
            bytesRead: sum.bytesRead + metric.bytesRead,
            bytesWritten: sum.bytesWritten + metric.bytesWritten,
          }),
          { bytesRead: 0, bytesWritten: 0 },
        ),
    }),
  );
}
it.each([TransactionConcurrency.OPTIMISTIC, TransactionConcurrency.PESSIMISTIC_WRITE])(
  "benchmarks contended updates without replaying callbacks (%s)",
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
    await databases[0]!.transaction((tx) => tx.insertDocument("accounts", { id: 1, balance: 0 }));
    let callbacks = 0,
      commits = 0,
      conflicts = 0;
    const started = performance.now();
    for (let round = 0; round < 10; round++) {
      let arrived = 0,
        release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await Promise.all(
        databases.map(async (database) => {
          try {
            await database.transaction(
              async (tx) => {
                callbacks++;
                const row = await tx.getDocument("accounts", 1);
                if (concurrency === TransactionConcurrency.OPTIMISTIC) {
                  if (++arrived === 4) release();
                  await gate;
                }
                await tx.updateDocument("accounts", 1, { balance: (row!.balance as number) + 1 });
              },
              { concurrency },
            );
            commits++;
          } catch (error) {
            if (!(error instanceof TransactionConflictError)) throw error;
            conflicts++;
          }
        }),
      );
    }
    expect(callbacks).toBe(40);
    expect(commits).toBe(concurrency === TransactionConcurrency.PESSIMISTIC_WRITE ? 40 : 10);
    expect(conflicts).toBe(40 - commits);
    expect((await databases[0]!.getDocument("accounts", 1))!.balance).toBe(commits);
    metrics(fake, `contended FakeS3 ${concurrency}`, commits, started);
    await Promise.all(databases.map((database) => database.close()));
  },
);
it("benchmarks dynamic transfers under independent clients", async () => {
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
    for (const id of [1, 2]) await tx.insertDocument("accounts", { id, balance: 1000 });
  });
  const started = performance.now();
  let callbacks = 0;
  for (let round = 0; round < 5; round++)
    await Promise.all(
      databases.map((database) =>
        database.transaction(
          async (tx) => {
            callbacks++;
            const from = await tx.getDocument("accounts", 1),
              to = await tx.getDocument("accounts", 2);
            await tx.updateDocument("accounts", 1, { balance: (from!.balance as number) - 1 });
            await tx.updateDocument("accounts", 2, { balance: (to!.balance as number) + 1 });
          },
          { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
        ),
      ),
    );
  expect(callbacks).toBe(20);
  expect((await databases[0]!.getDocument("accounts", 1))!.balance).toBe(980);
  expect((await databases[0]!.getDocument("accounts", 2))!.balance).toBe(1020);
  metrics(fake, "dynamic transfers FakeS3", 20, started);
  await databases[0]!.verifyIntegrity();
  await Promise.all(databases.map((database) => database.close()));
});
it("benchmarks bounded batched ownership and incremental cleanup across a larger table", async () => {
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
  await database.transaction(async (tx) => {
    for (let id = 1; id <= 256; id++) await tx.insertDocument("accounts", { id });
  });
  fake.calls.length = 0;
  const started = performance.now();
  await database.transaction(
    async (tx) => {
      let count = 0;
      for await (const _row of tx.query({
        collection: "accounts",
        orderBy: [{ field: "$id", direction: "ASC" }],
        limit: 256,
      }))
        count++;
      expect(count).toBe(256);
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  expect(
    fake.calls.filter(
      (command) =>
        command instanceof PutObjectCommand &&
        command.input.Key?.endsWith("/__duraxis/v1/manifest"),
    ),
  ).toHaveLength(9);
  let removed = 0,
    cursor: string | undefined;
  do {
    const page = await database.cleanupOwnership({ limit: 64, afterLock: cursor });
    removed += page.removedLocks;
    cursor = page.nextLock;
  } while (cursor);
  expect(removed).toBe(256);
  expect(database.getMetrics().concurrency).toMatchObject({
    acquiredLocks: 256,
    releasedLocks: 256,
    activeLocks: 0,
    activeLeases: 0,
  });
  metrics(fake, "256-row batch and cleanup FakeS3", 1, started);
  await database.close();
});
