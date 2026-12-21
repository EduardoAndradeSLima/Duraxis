import { afterEach, expect, it } from "vitest";
import {
  DuraxisDatabase,
  TransactionConcurrency,
  TransactionConflictError,
  UniqueIndexViolationError,
  recordKey,
} from "@duraxis/core";
import { S3StorageDriver } from "../../index.js";
import { FakeS3, testOptions } from "./fake-s3.js";
const drivers: S3StorageDriver[] = [];
afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close()));
});
function clients() {
  new FakeS3().install();
  return [0, 1].map(() => {
    const storage = new S3StorageDriver(testOptions);
    drivers.push(storage);
    return new DuraxisDatabase({ storage });
  }) as [DuraxisDatabase, DuraxisDatabase];
}
it.each([false, true])(
  "revalidates unique indexes on rebased pessimistic records (composite=%s)",
  async (composite) => {
    const [first, second] = clients();
    await first.defineCollection({
      name: "users",
      fields: {
        id: { type: "number", primary: true },
        email: { type: "string" },
        tenant: { type: "number" },
      },
      indexes: [
        {
          name: "email",
          unique: true,
          fields: [
            ...(composite ? [{ field: "tenant", order: "ASC" as const }] : []),
            { field: "email", order: "ASC" },
          ],
        },
      ],
    });
    await first.transaction(async (tx) => {
      for (const id of [1, 2])
        await tx.insertDocument("users", { id, email: String(id), tenant: 1 });
    });
    let arrived = 0,
      release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const callbacks = [0, 0];
    const results = await Promise.allSettled(
      [first, second].map((database, index) =>
        database.transaction(
          async (tx) => {
            callbacks[index]!++;
            await tx.updateDocument("users", index + 1, { email: "same" });
            if (++arrived === 2) release();
            await gate;
          },
          { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
        ),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.status === "rejected" && rejected.reason).toBeInstanceOf(
      UniqueIndexViolationError,
    );
    expect(callbacks).toEqual([1, 1]);
    await first.verifyIntegrity();
    await Promise.all([first.close(), second.close()]);
  },
);
it("rejects phantoms in an ordered limited protected selection before publishing writes", async () => {
  const [first, second] = clients();
  await first.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await first.transaction((tx) => tx.insertDocument("accounts", { id: 1, balance: 1 }));
  await expect(
    first.transaction(
      async (tx) => {
        for await (const _row of tx.query({
          collection: "accounts",
          where: { type: "comparison", field: "balance", operator: "gt", value: 0 },
          orderBy: [{ field: "$id", direction: "ASC" }],
          limit: 1,
        })) {
        }
        await second.transaction((candidate) =>
          candidate.insertDocument("accounts", { id: 2, balance: 2 }),
        );
        await tx.updateDocument("accounts", 1, { balance: 10 });
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
    ),
  ).rejects.toBeInstanceOf(TransactionConflictError);
  expect((await first.getDocument("accounts", 1))!.balance).toBe(1);
  expect(first.getMetrics().concurrency.predicateConflicts).toBe(1);
  await Promise.all([first.close(), second.close()]);
});
it.each(["existing", "absent"] as const)(
  "rejects %s record ABA dependencies after logical rebasing",
  async (dependency) => {
    const [first, second] = clients();
    await first.defineCollection({
      name: "accounts",
      fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
      indexes: [],
    });
    await first.transaction(async (tx) => {
      await tx.insertDocument("accounts", { id: 1, balance: 1 });
      await tx.insertDocument("accounts", { id: 2, balance: 2 });
    });
    await expect(
      first.transaction(async (tx) => {
        await tx.getDocument("accounts", dependency === "existing" ? 1 : 42);
        if (dependency === "existing") {
          await second.transaction((candidate) =>
            candidate.updateDocument("accounts", 1, { balance: 9 }),
          );
          await second.transaction((candidate) =>
            candidate.updateDocument("accounts", 1, { balance: 1 }),
          );
        } else {
          await second.transaction((candidate) =>
            candidate.insertDocument("accounts", { id: 42, balance: 42 }),
          );
          await second.transaction((candidate) => candidate.deleteDocument("accounts", 42));
        }
        await tx.updateDocument("accounts", 2, { balance: 20 });
      }),
    ).rejects.toBeInstanceOf(TransactionConflictError);
    expect((await first.getDocument("accounts", 2))!.balance).toBe(2);
    await Promise.all([first.close(), second.close()]);
  },
);
it("validates the complete optimistic read set to prevent write skew", async () => {
  const [first, second] = clients();
  await first.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await first.transaction(async (tx) => {
    for (const id of [1, 2]) await tx.insertDocument("accounts", { id, balance: 1 });
  });
  let arrived = 0,
    release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const results = await Promise.allSettled(
    [first, second].map((database, index) =>
      database.transaction(async (tx) => {
        await tx.getDocument("accounts", 1);
        await tx.getDocument("accounts", 2);
        if (++arrived === 2) release();
        await gate;
        await tx.updateDocument("accounts", index + 1, { balance: 0 });
      }),
    ),
  );
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  const failure = results.find((result) => result.status === "rejected");
  expect(failure?.status === "rejected" && failure.reason).toBeInstanceOf(TransactionConflictError);
  expect(
    ((await first.getDocument("accounts", 1))!.balance as number) +
      ((await first.getDocument("accounts", 2))!.balance as number),
  ).toBe(1);
  await Promise.all([first.close(), second.close()]);
});
it("enforces locks for raw record writes and isolates equal record IDs by namespace", async () => {
  const [first, second] = clients();
  await first.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await first.transaction((tx) => tx.insertDocument("accounts", { id: 1, balance: 1 }));
  const isolated = new DuraxisDatabase({ storage: drivers[1]!, namespace: "separate" });
  await isolated.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await isolated.transaction((tx) => tx.insertDocument("accounts", { id: 1, balance: 2 }));
  await first.transaction(
    async (owner) => {
      await owner.getDocument("accounts", 1);
      await expect(
        second.transaction((tx) =>
          tx.put(
            recordKey("accounts", 1),
            new TextEncoder().encode(JSON.stringify({ balance: 99 })),
          ),
        ),
      ).rejects.toThrow("Reserved internal collection key");
      await isolated.transaction(
        async (tx) => {
          expect((await tx.getDocument("accounts", 1))!.balance).toBe(2);
          await tx.updateDocument("accounts", 1, { balance: 3 });
        },
        { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
      );
    },
    { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
  );
  expect((await first.getDocument("accounts", 1))!.balance).toBe(1);
  expect((await isolated.getDocument("accounts", 1))!.balance).toBe(3);
  await Promise.all([first.close(), second.close(), isolated.close()]);
});
