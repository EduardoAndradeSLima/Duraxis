import { Readable } from "node:stream";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { S3StorageDriver, S3OwnershipRecovery } from "../../index.js";
import { FakeS3, serviceError, testOptions } from "../driver/fake-s3.js";

const limits = vi.hoisted(() => ({
  maxInventoryObjects: 8,
  maxInventoryBytes: 6000,
  maxConcurrentReads: 4,
  maxVerificationMs: 1000,
}));
vi.mock("../../s3-storage.options.js", async (original) => ({
  ...(await original<typeof import("../../s3-storage.options.js")>()),
  RECOVERY_LIMITS: limits,
  MAX_BUFFER_BYTES: 65536,
}));
let service: FakeS3;
const options = { ...testOptions, prefix: "bounded", ownership: "exclusive" as const };
const admins: S3OwnershipRecovery[] = [];
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
beforeEach(() => {
  Object.assign(limits, {
    maxInventoryObjects: 8,
    maxInventoryBytes: 6000,
    maxConcurrentReads: 4,
    maxVerificationMs: 1000,
  });
  service = new FakeS3();
  service.install();
});
afterEach(async () => {
  vi.useRealTimers();
  service.before = undefined;
  service.mutateResponse = undefined;
  await Promise.all(admins.splice(0).map((admin) => admin.close()));
  vi.restoreAllMocks();
});
async function setup(count = 8, size = 10) {
  const storage = new S3StorageDriver(options);
  for (let index = 0; index < count; index++)
    await storage.put(`item${index}`, new Uint8Array(size), { condition: { type: "if-absent" } });
  await storage.close();
  const admin = new S3OwnershipRecovery(options);
  admins.push(admin);
  return { admin, expectedVersion: (await admin.inspect()).version, validate: async () => {} };
}
const isData = (command: object): command is GetObjectCommand =>
  command instanceof GetObjectCommand && command.input.Key!.includes("/data/");

it("bounds physical reads to four workers", async () => {
  const { admin, ...request } = await setup();
  const gate = deferred(),
    ready = deferred();
  let active = 0,
    peak = 0,
    admitted = 0;
  service.before = async (command) => {
    if (!isData(command)) return;
    active++;
    admitted++;
    peak = Math.max(peak, active);
    if (admitted === 4) ready.resolve();
    await gate.promise;
    active--;
  };
  const pending = admin.validate(request);
  await ready.promise;
  expect(admitted).toBe(4);
  gate.resolve();
  await pending;
  expect(peak).toBe(4);
  expect(admitted).toBe(8);
});

it("shares the existing buffer budget across concurrent responses instead of allocating four full bodies", async () => {
  const { admin, ...request } = await setup(4, 16384);
  const gate = deferred(),
    ready = deferred();
  let bodies = 0,
    peak = 0;
  service.mutateResponse = (command, response) => {
    if (!isData(command)) return;
    const body = service.entries.get(`${options.bucket}/${command.input.Key}`)!.body;
    Reflect.set(
      response,
      "Body",
      Readable.from(
        (async function* () {
          bodies++;
          peak = Math.max(peak, bodies);
          ready.resolve();
          try {
            await gate.promise;
            yield body;
          } finally {
            bodies--;
          }
        })(),
      ),
    );
  };
  const pending = admin.validate(request);
  await ready.promise;
  expect(peak).toBe(1);
  gate.resolve();
  await pending;
  expect(peak).toBe(1);
});

it.each(["objects", "inventory-bytes", "read-bytes"])(
  "fails closed when %s exceeds its budget",
  async (kind) => {
    const { admin, ...request } = await setup(
      kind === "objects" ? 9 : 2,
      kind === "read-bytes" ? 24576 : 10,
    );
    if (kind === "inventory-bytes") limits.maxInventoryBytes = 100;
    const before = service.calls.length;
    await expect(admin.recover({ ...request, confirmOffline: true })).rejects.toMatchObject({
      code: "RESOURCE_LIMIT",
    });
    expect(service.calls.slice(before).some((command) => command instanceof PutObjectCommand)).toBe(
      false,
    );
  },
);

it.each(["cancel", "read-failure", "deadline"])(
  "stops new admission and drains pending work on %s",
  async (mode) => {
    const { admin, ...request } = await setup();
    const gate = deferred(),
      ready = deferred(),
      first = deferred();
    const controller = new AbortController();
    let admitted = 0;
    service.before = async (command) => {
      if (!isData(command)) return;
      const index = admitted++;
      if (admitted === 4) ready.resolve();
      await (mode === "read-failure" && index === 0 ? first.promise : gate.promise);
      if (mode === "read-failure" && index === 0) throw serviceError("AccessDenied", 403);
    };
    if (mode === "deadline") vi.useFakeTimers();
    const pending = admin.recover({ ...request, confirmOffline: true, signal: controller.signal });
    const rejected = expect(pending).rejects.toMatchObject({
      code:
        mode === "deadline"
          ? "RESOURCE_LIMIT"
          : mode === "read-failure"
            ? "ACCESS_DENIED"
            : "UNKNOWN",
    });
    await ready.promise;
    if (mode === "deadline") await vi.advanceTimersByTimeAsync(1001);
    else if (mode === "cancel") controller.abort(new Error("cancelled"));
    else {
      first.resolve();
      await new Promise((resolve) => setImmediate(resolve));
    }
    let closed = false;
    const closing = admin.close().then(() => {
      closed = true;
    });
    expect(closed).toBe(false);
    gate.resolve();
    first.resolve();
    await rejected;
    await closing;
    expect(admitted).toBe(4);
  },
);

it.each(["first", "second"])(
  "detects duplicate entries in the %s inventory, including balanced omissions",
  async (pass) => {
    const { admin, ...request } = await setup(3);
    let inventories = 0;
    service.mutateResponse = (command, response) => {
      if (!(command instanceof ListObjectsV2Command) || !command.input.Prefix?.endsWith("/data/"))
        return;
      if (++inventories !== (pass === "first" ? 1 : 2)) return;
      const entries = Reflect.get(response, "Contents") as object[];
      entries[1] = entries[0]!;
    };
    await expect(admin.validate(request)).rejects.toMatchObject({ code: "CORRUPTION" });
  },
);

it.each(["missing", "version", "payload"])(
  "detects a concurrently %s physical object",
  async (kind) => {
    const { admin, ...request } = await setup(1);
    service.before = (command) => {
      if (!isData(command)) return;
      const key = `${options.bucket}/${command.input.Key}`,
        entry = service.entries.get(key)!;
      if (kind === "missing") service.entries.delete(key);
      else if (kind === "version") service.entries.set(key, { ...entry, etag: '"changed"' });
      else {
        const body = new Uint8Array(entry.body);
        body[body.length - 1] ^= 1;
        service.entries.set(key, { ...entry, body });
      }
    };
    await expect(admin.validate(request)).rejects.toMatchObject({
      code: kind === "version" ? "OWNERSHIP_CONFLICT" : "CORRUPTION",
    });
  },
);

it("fully validates tombstones and distinguishes them from missing objects", async () => {
  const storage = new S3StorageDriver(options);
  const written = await storage.put("deleted", new Uint8Array([7]), {
    condition: { type: "if-absent" },
  });
  if (!written.success) throw new Error("fixture write failed");
  await storage.delete("deleted", { condition: { type: "if-version", version: written.version } });
  await storage.close();
  const admin = new S3OwnershipRecovery(options);
  admins.push(admin);
  await admin.validate({
    expectedVersion: (await admin.inspect()).version,
    validate: async () => {},
  });
});
