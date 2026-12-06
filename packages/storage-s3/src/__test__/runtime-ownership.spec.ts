import { PutObjectCommand } from "@aws-sdk/client-s3";
import { DuraxisDatabase, TransactionConcurrency } from "@duraxis/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { S3StorageDriver } from "../index.js";
import { OWNED_PREFIX } from "../runtime-ownership.js";
import { FakeS3, testOptions } from "./fake-s3.js";

let service: FakeS3;
const drivers: S3StorageDriver[] = [];
function create(prefix = "stable") {
  const driver = new S3StorageDriver({ ...testOptions, prefix, experimentalMultiRuntime: false });
  drivers.push(driver);
  return driver;
}
beforeEach(() => {
  service = new FakeS3();
  service.install();
});
afterEach(async () => {
  service.before = undefined;
  service.after = undefined;
  await Promise.all(drivers.splice(0).map((driver) => driver.close()));
  vi.restoreAllMocks();
});
const write = (driver: S3StorageDriver, key = "key") =>
  driver.put(key, new Uint8Array([1]), { condition: { type: "if-absent" } });

it("elects exactly one owner before any namespace data mutation", async () => {
  const results = await Promise.allSettled([write(create()), write(create())]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(results.find((result) => result.status === "rejected")).toMatchObject({
    reason: { code: "OWNERSHIP_CONFLICT" },
  });
  expect([...service.entries.keys()].filter((key) => key.endsWith("/data/key"))).toHaveLength(1);
});

it("drains delayed publishers before release and rejects the old driver after transfer", async () => {
  const old = create();
  await write(old);
  let ready!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  service.before = async (command) => {
    if (command instanceof PutObjectCommand && command.input.Key?.endsWith("/data/delayed")) {
      ready();
      await gate;
    }
  };
  const pending = write(old, "delayed");
  await started;
  const closing = old.close();
  await expect(write(create())).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
  release();
  await pending;
  await closing;
  const next = create();
  expect((await next.get("delayed"))?.data).toEqual(new Uint8Array([1]));
  await expect(write(old, "stale")).rejects.toMatchObject({ code: "CLOSED" });
});

it("never steals an interrupted or paused owner's non-expiring claim", async () => {
  await write(create());
  // No close: same remote state as a process killed after claim publication.
  await expect(create().get("key")).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
});

it("retains ownership after an ambiguous data publication even on graceful close", async () => {
  const old = create();
  service.after = (command) => {
    if (command instanceof PutObjectCommand && command.input.Key?.endsWith("/data/key"))
      throw Object.assign(new Error("response lost"), { code: "ECONNRESET" });
  };
  await expect(write(old)).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
  service.after = undefined;
  await old.close();
  await expect(write(create())).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
});

it("fails closed after ambiguous claim acquisition without writing user data", async () => {
  service.after = (command) => {
    if (command instanceof PutObjectCommand && command.input.Key?.endsWith("/runtime"))
      throw Object.assign(new Error("response lost"), { code: "ECONNRESET" });
  };
  const old = create();
  await expect(write(old)).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
  service.after = undefined;
  await old.close();
  expect([...service.entries.keys()].some((key) => key.endsWith("/data/key"))).toBe(false);
  await expect(write(create())).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
});

it("isolates nested namespaces and refuses experimental joining of an exclusive owner", async () => {
  const first = create("tenant"),
    nested = create("tenant/child");
  await write(first);
  await write(nested);
  expect(await first.get("child/key")).toBeNull();
  const shared = new S3StorageDriver({ ...testOptions, prefix: "tenant" });
  drivers.push(shared);
  const before = service.calls.length;
  await expect(shared.get("key")).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
  expect(
    service.calls.slice(before).filter((command) => command instanceof PutObjectCommand),
  ).toHaveLength(0);
});

it.each([TransactionConcurrency.OPTIMISTIC, TransactionConcurrency.PESSIMISTIC_WRITE])(
  "keeps concurrent requests and transactions functional in one %s runtime",
  async (concurrency) => {
    const driver = create();
    const database = new DuraxisDatabase({ storage: driver });
    expect(() => new DuraxisDatabase({ storage: driver })).toThrow("active database runtime");
    await database.defineCollection({
      name: "records",
      fields: { id: { type: "number", primary: true }, value: { type: "number" } },
      indexes: [],
    });
    await database.transaction(async (tx) => {
      for (let index = 0; index < 8; index++)
        await tx.insertDocument("records", { id: index, value: index });
    });
    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        database.transaction((tx) => tx.updateDocument("records", index, { value: index + 1 }), {
          concurrency,
        }),
      ),
    );
    for (let index = 0; index < 8; index++)
      expect((await database.getDocument("records", index))?.value).toBe(index + 1);
    await database.verifyIntegrity();
    const calls = service.calls.length;
    await expect(
      database.collectGarbage(driver, {
        dryRun: false,
        exclusiveMaintenance: true,
        olderThanMs: 0,
      }),
    ).rejects.toThrow("verified single-owner");
    expect(service.calls).toHaveLength(calls);
    const beforeInventory = service.calls.length;
    expect((await database.collectGarbage(driver, { dryRun: true })).deleted).toBe(0);
    expect(
      service.calls.slice(beforeInventory).filter((command) => command instanceof PutObjectCommand),
    ).toHaveLength(0);
    await database.close({ closeStorage: true });
    const reopened = new DuraxisDatabase({ storage: create() });
    await reopened.verifyIntegrity();
    await reopened.close({ closeStorage: true });
  },
);

it("reconstructs a stopped stable V1 namespace without losing outcome evidence", async () => {
  const source = create();
  const database = new DuraxisDatabase({ storage: source });
  let transactionId = "";
  await database.transaction((tx) => {
    transactionId = tx.id;
    return tx.put("retained", new Uint8Array([7]));
  });
  // Retain a claim as after interrupted/ambiguous shutdown; no in-place takeover.
  service.after = (command) => {
    if (
      command instanceof PutObjectCommand &&
      (command.input.Key === "uncertain" || command.input.Key?.endsWith("/uncertain"))
    )
      throw Object.assign(new Error("lost"), { code: "ECONNRESET" });
  };
  await expect(write(source, "uncertain")).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
  service.after = undefined;
  await database.close({ closeStorage: true });
  const recovery = new S3StorageDriver({
    ...testOptions,
    experimentalMultiRuntime: false,
    prefix: "stable",
    recoveryReadOnly: true,
  });
  drivers.push(recovery);
  const requests = service.calls.length;
  await expect(write(recovery)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  await expect(
    recovery.delete("retained", { condition: { type: "if-absent" } }),
  ).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  expect(service.calls).toHaveLength(requests);
  const target = create("rebuilt");
  for await (const entry of recovery.iterate("")) {
    const object = await recovery.get(entry.key);
    if (!object || object.version !== entry.version)
      throw new Error("Source changed during offline reconstruction");
    expect(
      (await target.put(entry.key, object.data, { condition: { type: "if-absent" } })).success,
    ).toBe(true);
    expect((await target.get(entry.key))?.data).toEqual(object.data);
  }
  const restored = new DuraxisDatabase({ storage: target });
  await restored.verifyIntegrity();
  expect(await restored.verifyHistory()).toBe(1);
  expect(await restored.getCommitStatus(transactionId)).toBe("committed");
  await restored.transaction(async (tx) =>
    expect(await tx.get("retained")).toEqual(new Uint8Array([7])),
  );
  await restored.transaction((tx) => tx.put("next", new Uint8Array([8])));
  await restored.close({ closeStorage: true });
  await expect(create().get("retained")).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
});

it("uses ownership requests only at acquisition and release, with no renewal per data request", async () => {
  const first = create();
  await write(first);
  expect(service.calls).toHaveLength(6);
  await first.get("key");
  await write(first, "next");
  expect(service.calls).toHaveLength(8);
  await first.close();
  expect(service.calls).toHaveLength(9);
  const next = create();
  await next.get("key");
  expect(service.calls).toHaveLength(12);
});

it("rejects a corrupted ownership body without touching database objects", async () => {
  await write(create());
  const claim = [...service.entries.entries()].find(([key]) => key.endsWith("/runtime"))!;
  const corrupted = new Uint8Array(claim[1].body);
  corrupted[corrupted.length - 1] ^= 1;
  service.entries.set(claim[0], { ...claim[1], body: corrupted });
  const before = service.calls.length;
  await expect(write(create(), "forbidden")).rejects.toMatchObject({ code: "CORRUPTION" });
  expect(
    service.calls
      .slice(before)
      .filter(
        (command) => command instanceof PutObjectCommand && command.input.Key?.includes("/data/"),
      ),
  ).toHaveLength(0);
});
