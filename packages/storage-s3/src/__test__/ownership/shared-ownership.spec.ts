import { PutObjectCommand } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  DuraxisDatabase,
  TransactionConflictError,
  CommitOutcomeUnknownError,
} from "@duraxis/core";
import { S3StorageDriver, S3OwnershipRecovery, type S3StorageDriverOptions } from "../../index.js";
import { FakeS3, testOptions } from "../driver/fake-s3.js";

let service: FakeS3;
const drivers: S3StorageDriver[] = [];
const options = {
  ...testOptions,
  ownership: "shared" as const,
};
function driver(extra: Partial<S3StorageDriverOptions> = {}) {
  const storage = new S3StorageDriver({ ...options, ...extra });
  drivers.push(storage);
  return storage;
}
beforeEach(() => {
  service = new FakeS3();
  service.install();
});
afterEach(async () => {
  service.before = undefined;
  service.after = undefined;
  await Promise.all(drivers.splice(0).map((storage) => storage.close()));
  vi.restoreAllMocks();
});

it.each([
  [{}, false],
  [{ ownership: "exclusive" }, true],
  [{ ownership: "shared" }, false],
] as const)("resolves ownership configuration %j", (config, singleRuntime) => {
  expect(driver({ ownership: undefined, ...config }).capabilities.singleRuntime).toBe(
    singleRuntime,
  );
});
it.each([
  { ownership: "watch" },
  { ownership: null },
  { ownership: true },
  { ownership: false },
  { ownership: "" },
])("rejects invalid ownership configuration %j before I/O", (config) => {
  expect(() => driver(config as unknown as Partial<S3StorageDriverOptions>)).toThrow(TypeError);
  expect(service.calls).toHaveLength(0);
});

it("conditionally creates one persistent marker and never modifies it during shared reopen/close", async () => {
  const first = driver(),
    second = driver();
  await Promise.all([first.get("missing"), second.get("missing")]);
  const marker = [...service.entries].find(([key]) => key.endsWith("/runtime"))!;
  for (let cycle = 0; cycle < 3; cycle++) {
    await driver().get("missing");
    await Promise.all([first.close(), second.close()]);
    expect(service.entries.get(marker[0])).toBe(marker[1]);
  }
  const writes = service.calls.filter(
    (command) => command instanceof PutObjectCommand && command.input.Key?.endsWith("/runtime"),
  );
  // A racing initializer may lose its conditional initialization; joiners never rewrite.
  expect(writes.length).toBeLessThanOrEqual(2);
  expect(writes.every((command) => (command as PutObjectCommand).input.IfNoneMatch === "*")).toBe(
    true,
  );
});

it("requires exclusive release before shared admission and rejects conversion back", async () => {
  const exclusive = driver({ ownership: "exclusive" });
  await exclusive.get("missing");
  await expect(driver().get("missing")).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
  await exclusive.close();
  const released = [...service.entries.values()][0]!.etag;
  await driver().get("missing");
  const transition = [...service.calls]
    .reverse()
    .find(
      (command) => command instanceof PutObjectCommand && command.input.Key?.endsWith("/runtime"),
    ) as PutObjectCommand;
  expect(transition.input.IfMatch).toBe(released);
  await expect(driver({ ownership: "exclusive" }).get("missing")).rejects.toMatchObject({
    code: "OWNERSHIP_CONFLICT",
  });
  const admin = new S3OwnershipRecovery(options);
  try {
    expect((await admin.inspect()).state).toBe("shared");
    await expect(
      admin.validate({
        expectedVersion: (await admin.inspect()).version,
        validate: async () => {},
      }),
    ).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
  } finally {
    await admin.close();
  }
});

it("rejects stale transactional snapshots instead of overwriting another runtime's commit", async () => {
  const first = new DuraxisDatabase({ storage: driver() }),
    second = new DuraxisDatabase({ storage: driver() });
  try {
    await first.transaction((tx) => tx.put("value", new Uint8Array([0])));
    let ready!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const stale = first.transaction(async (tx) => {
      calls++;
      await tx.get("value");
      ready();
      await gate;
      tx.put("value", new Uint8Array([1]));
    });
    const rejected = expect(stale).rejects.toBeInstanceOf(TransactionConflictError);
    await started;
    await second.transaction((tx) => tx.put("value", new Uint8Array([2])));
    release();
    await rejected;
    expect(calls).toBe(1);
    expect(await first.transaction((tx) => tx.get("value"))).toEqual(new Uint8Array([2]));
    await first.verifyIntegrity();
    await expect(
      first.collectGarbage(drivers[0]!, { dryRun: false, exclusiveMaintenance: true }),
    ).rejects.toThrow();
  } finally {
    await Promise.all([first.close({ closeStorage: true }), second.close({ closeStorage: true })]);
  }
});

it("reconciles a remotely committed Head with a lost response without replaying its callback", async () => {
  const first = new DuraxisDatabase({ storage: driver() });
  let id = "",
    calls = 0;
  service.after = (command) => {
    if (command instanceof PutObjectCommand && command.input.Key?.endsWith("/manifest"))
      throw Object.assign(new Error("lost response"), { code: "ECONNRESET" });
  };
  await expect(
    first.transaction((tx) => {
      calls++;
      id = tx.id;
      tx.put("retained", new Uint8Array([7]));
    }),
  ).rejects.toBeInstanceOf(CommitOutcomeUnknownError);
  service.after = undefined;
  await first.close({ closeStorage: true });
  const next = new DuraxisDatabase({ storage: driver() });
  try {
    expect(calls).toBe(1);
    expect(await next.resolveCommitOutcome(id)).toBe("COMMITTED");
    expect(await next.transaction((tx) => tx.get("retained"))).toEqual(new Uint8Array([7]));
    await next.transaction((tx) => tx.put("new", new Uint8Array([8])));
    await next.verifyIntegrity();
    await next.verifyHistory();
  } finally {
    await next.close({ closeStorage: true });
  }
});
