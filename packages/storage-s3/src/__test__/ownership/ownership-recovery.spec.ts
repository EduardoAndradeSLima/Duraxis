import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { DuraxisDatabase, verifyOfflineRecovery } from "@duraxis/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { S3OwnershipRecovery, S3StorageDriver } from "../../index.js";
import { encodeObject, HEADER_BYTES } from "../../s3-object.codec.js";
import { FakeS3, serviceError, testOptions } from "../driver/fake-s3.js";

let service: FakeS3;
const options = { ...testOptions, prefix: "recover", ownership: "exclusive" as const };
const resources: { close(): Promise<void> }[] = [];
function driver() {
  const value = new S3StorageDriver(options);
  resources.push(value);
  return value;
}
function admin() {
  const value = new S3OwnershipRecovery(options);
  resources.push(value);
  return value;
}
const validate = verifyOfflineRecovery;
const put = (storage: S3StorageDriver, key: string) =>
  storage.put(key, new Uint8Array([1]), { condition: { type: "if-absent" } });
async function interrupted() {
  const storage = driver();
  const db = new DuraxisDatabase({ storage });
  let transactionId = "";
  await db.transaction(async (tx) => {
    transactionId = tx.id;
    await tx.put("retained", new Uint8Array([7]));
  });
  service.after = (command) => {
    if (command instanceof PutObjectCommand && command.input.Key?.endsWith("/uncertain"))
      throw new Error("lost response");
  };
  await expect(put(storage, "uncertain")).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
  service.after = undefined;
  await db.close({ closeStorage: true });
  return transactionId;
}
beforeEach(() => {
  service = new FakeS3();
  service.install();
});
afterEach(async () => {
  service.before = undefined;
  service.after = undefined;
  service.mutateResponse = undefined;
  await Promise.all(resources.splice(0).map((value) => value.close()));
  vi.restoreAllMocks();
});

it("recovers exclusive ownership without rewriting encrypted records", async () => {
  const encryption = { keys: { personal: Buffer.alloc(32, 1) } };
  const storage = driver();
  const db = new DuraxisDatabase({ storage, encryption });
  const notes = "reserved for the next reading group";
  try {
    await db.defineCollection({
      name: "readers",
      fields: {
        id: { type: "string", primary: true },
        notes: { type: "string", encrypted: { mode: "randomized", keyId: "personal" } },
      },
      indexes: [],
    });
    await db.transaction((tx) => tx.insertDocument("readers", { id: "r1", notes }));
    service.after = (command) => {
      if (command instanceof PutObjectCommand && command.input.Key?.endsWith("/uncertain"))
        throw new Error("lost response");
    };
    await expect(put(storage, "uncertain")).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
  } finally {
    service.after = undefined;
    await db.close({ closeStorage: true });
  }

  const recovery = admin();
  const observed = await recovery.inspect();
  expect(observed.state).toBe("active");
  const expectedVersion = observed.version;
  const entries = new Map(service.entries);
  for (const entry of entries.values())
    expect(Buffer.from(entry.body).includes(Buffer.from(notes))).toBe(false);
  await expect(recovery.validate({ expectedVersion, validate })).rejects.toThrow(
    /Missing field encryption key/,
  );
  expect(await recovery.inspect()).toMatchObject({ state: "active", version: expectedVersion });
  await recovery.recover({
    expectedVersion,
    confirmOffline: true,
    validate: (reader) => verifyOfflineRecovery(reader, { encryption }),
  });
  for (const [key, entry] of entries)
    if (!key.endsWith("/runtime")) expect(service.entries.get(key)).toEqual(entry);

  const reopened = new DuraxisDatabase({ storage: driver(), encryption });
  try {
    await reopened.verifyIntegrity();
    expect(await reopened.getDocument("readers", "r1")).toEqual({});
    const rows = await reopened.queryAll({ collection: "readers", decrypt: ["notes"] });
    expect(rows.map((row) => row.document)).toEqual([{ notes }]);
  } finally {
    await reopened.close({ closeStorage: true });
  }
});

it("inspects without claiming or releasing; recovers the original prefix and preserves all data bytes", async () => {
  const id = await interrupted();
  const recovery = admin();
  const before = service.calls.length;
  const observed = await recovery.inspect();
  expect(observed).toMatchObject({ state: "active", namespace: "recover/" });
  const entries = new Map(service.entries);
  await recovery.validate({ expectedVersion: observed.version, validate });
  expect(
    service.calls.slice(before).every((command) => !(command instanceof PutObjectCommand)),
  ).toBe(true);
  await recovery.recover({ expectedVersion: observed.version, confirmOffline: true, validate });
  const changes = [...service.entries].filter(
    ([key, value]) => entries.get(key)?.etag !== value.etag,
  );
  expect(changes).toHaveLength(1);
  expect(changes[0]![0]).toMatch(/\/runtime$/);
  for (const [key, value] of entries)
    if (!key.endsWith("/runtime")) expect(service.entries.get(key)).toEqual(value);
  const reopened = new DuraxisDatabase({ storage: driver() });
  await reopened.verifyIntegrity();
  expect(await reopened.verifyHistory()).toBe(1);
  expect(await reopened.getCommitStatus(id)).toBe("committed");
  await reopened.transaction(async (tx) =>
    expect(await tx.get("retained")).toEqual(new Uint8Array([7])),
  );
  await reopened.transaction((tx) => tx.put("next", new Uint8Array([8])));
  await reopened.close({ closeStorage: true });
  const next = new DuraxisDatabase({ storage: driver() });
  await next.verifyIntegrity();
  await next.close({ closeStorage: true });
});

it("requires confirmation, a current version and a verifier before any mutation", async () => {
  await interrupted();
  const recovery = admin();
  const { version } = await recovery.inspect();
  const count = service.calls.length;
  await expect(
    recovery.recover({ expectedVersion: version, confirmOffline: false, validate }),
  ).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
  expect(service.calls).toHaveLength(count);
  await expect(
    recovery.recover({ expectedVersion: '"stale"', confirmOffline: true, validate }),
  ).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
  expect(service.calls.slice(count).some((command) => command instanceof PutObjectCommand)).toBe(
    false,
  );
});

it("permits only one concurrent recovery with the inspected ETag", async () => {
  await interrupted();
  const first = admin(),
    second = admin();
  const { version } = await first.inspect();
  const results = await Promise.allSettled(
    [first, second].map((recovery) =>
      recovery.recover({ expectedVersion: version, confirmOffline: true, validate }),
    ),
  );
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
});

it.each(["network", "missing-etag"])(
  "fails conservatively after an ambiguous recovery (%s), without retrying",
  async (mode) => {
    await interrupted();
    const recovery = admin();
    const { version } = await recovery.inspect();
    const before = service.calls.length;
    service.after = (command) => {
      if (mode === "network" && command instanceof PutObjectCommand)
        throw new Error("lost response");
    };
    service.mutateResponse = (command, response) => {
      if (mode === "missing-etag" && command instanceof PutObjectCommand)
        Reflect.deleteProperty(response, "ETag");
    };
    await expect(
      recovery.recover({ expectedVersion: version, confirmOffline: true, validate }),
    ).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
    await expect(
      recovery.recover({ expectedVersion: version, confirmOffline: true, validate }),
    ).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
    expect(
      service.calls.slice(before).filter((command) => command instanceof PutObjectCommand),
    ).toHaveLength(1);
  },
);

it.each([null, { format: 2 }, { state: "shared" }])(
  "rejects malformed, incompatible and shared ownership: %j",
  async (override) => {
    await interrupted();
    const [key, entry] = [...service.entries].find(([key]) => key.endsWith("/runtime"))!;
    const record =
      override === null
        ? null
        : {
            identity: "duraxis.stable.s3-owner",
            format: 1,
            nonce: randomUUID(),
            state: "active",
            ...override,
          };
    const body = encodeObject(Buffer.from(JSON.stringify(record)), key, "live");
    service.entries.set(key, {
      ...entry,
      body,
      metadata: {
        ...entry.metadata,
        "duraxis-header": Buffer.from(body.subarray(0, HEADER_BYTES)).toString("base64"),
      },
    });
    const recovery = admin();
    const before = service.calls.length;
    if (record?.state === "shared") {
      const observed = await recovery.inspect();
      await expect(
        recovery.recover({ expectedVersion: observed.version, confirmOffline: true, validate }),
      ).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
    } else await expect(recovery.inspect()).rejects.toMatchObject({ code: "CORRUPTION" });
    expect(service.calls.slice(before).some((command) => command instanceof PutObjectCommand)).toBe(
      false,
    );
  },
);

it("rejects missing ownership, integrity failures and changes discovered during validation", async () => {
  await expect(admin().inspect()).rejects.toMatchObject({ code: "CORRUPTION" });
  await interrupted();
  const first = admin();
  const { version } = await first.inspect();
  const before = service.calls.length;
  await expect(
    first.recover({
      expectedVersion: version,
      confirmOffline: true,
      validate: async () => {
        throw new Error("broken transaction evidence");
      },
    }),
  ).rejects.toThrow("broken transaction evidence");
  expect(service.calls.slice(before).some((command) => command instanceof PutObjectCommand)).toBe(
    false,
  );
  const second = admin();
  await expect(
    second.recover({
      expectedVersion: version,
      confirmOffline: true,
      validate: async () => {
        const [key, entry] = [...service.entries].find(([key]) => key.endsWith("/uncertain"))!;
        service.entries.set(key, { ...entry, etag: '"changed"' });
      },
    }),
  ).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
});

it.each([403, 400, 412, 429])(
  "releases after a definitively rejected write (%s)",
  async (status) => {
    const storage = driver();
    await storage.get("initial");
    service.before = (command) => {
      if (command instanceof PutObjectCommand && command.input.Key?.endsWith("/data/fail"))
        throw serviceError("Rejected", status);
    };
    await put(storage, "fail").catch(() => undefined);
    service.before = undefined;
    await storage.close();
    await expect(driver().get("initial")).resolves.toBeNull();
  },
);

it("releases after read and local validation failures, but never clears established mutation uncertainty", async () => {
  const storage = driver();
  await storage.get("initial");
  await expect(put(storage, "\0bad")).rejects.toMatchObject({ code: "INVALID_KEY" });
  service.before = (command) => {
    if (command instanceof GetObjectCommand) throw serviceError("AccessDenied", 403);
  };
  await expect(storage.get("read")).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  service.before = undefined;
  await storage.close();
  const uncertain = driver();
  service.after = (command) => {
    if (command instanceof PutObjectCommand && command.input.Key?.endsWith("/data/fail"))
      throw new Error("lost");
  };
  await expect(put(uncertain, "fail")).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
  service.after = undefined;
  await put(uncertain, "success");
  await uncertain.close();
  await expect(driver().get("initial")).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
});

it("recovers bytes produced by the released 1.0.0 storage and Core implementations", async () => {
  const fixture = JSON.parse(
    await readFile(new URL("../fixtures/stable-1.0.0.json", import.meta.url), "utf8"),
  ) as {
    transactionId: string;
    entries: {
      key: string;
      body: string;
      etag: string;
      metadata: Record<string, string>;
      modified: string;
    }[];
  };
  for (const entry of fixture.entries)
    service.entries.set(entry.key, {
      ...entry,
      body: Buffer.from(entry.body, "base64"),
      modified: new Date(entry.modified),
    });
  const historicalOptions = { ...options, prefix: "released-v1" };
  const recovery = new S3OwnershipRecovery(historicalOptions);
  resources.push(recovery);
  const { version } = await recovery.inspect();
  const before = new Map(service.entries);
  await recovery.recover({ expectedVersion: version, confirmOffline: true, validate });
  for (const [key, entry] of before)
    if (!key.endsWith("/runtime")) expect(service.entries.get(key)).toEqual(entry);
  const storage = new S3StorageDriver(historicalOptions);
  resources.push(storage);
  const db = new DuraxisDatabase({ storage });
  try {
    expect((await db.getDocument("records", 1))?.value).toBe(17);
    expect(await db.getCommitStatus(fixture.transactionId)).toBe("committed");
    await db.verifyIntegrity();
    expect((await db.transaction((tx) => tx.insertDocument("records", { value: 18 }))).id).toBe(2);
  } finally {
    await db.close({ closeStorage: true });
  }
});

it("keeps the administrative reader immutable and drains admitted validation before repeated close", async () => {
  await interrupted();
  const recovery = admin();
  const { version } = await recovery.inspect();
  let release!: () => void, ready!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = recovery.recover({
    expectedVersion: version,
    confirmOffline: true,
    validate: async (reader) => {
      await expect(
        reader.put("forbidden", new Uint8Array([1]), { condition: { type: "if-absent" } }),
      ).rejects.toMatchObject({ code: "ACCESS_DENIED" });
      ready();
      await gate;
      await verifyOfflineRecovery(reader);
    },
  });
  await started;
  const closing = recovery.close();
  expect(recovery.close()).toBe(closing);
  await expect(recovery.inspect()).rejects.toMatchObject({ code: "CLOSED" });
  release();
  await pending;
  await closing;
  expect((await admin().inspect()).state).toBe("released");
});

it.each([408, 500, 503])(
  "retains uncertainty for a timed-out or unknown server-side mutation (%s)",
  async (status) => {
    const storage = driver();
    await storage.get("initial");
    service.after = (command) => {
      if (command instanceof PutObjectCommand && command.input.Key?.endsWith("/data/unknown"))
        throw serviceError(status === 503 ? "SlowDown" : "RequestTimeout", status);
    };
    await expect(put(storage, "unknown")).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
    service.after = undefined;
    await storage.close();
    await expect(driver().get("initial")).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
  },
);

it("cancels read-only verification before the recovery mutation", async () => {
  await interrupted();
  const recovery = admin();
  const { version } = await recovery.inspect();
  const controller = new AbortController();
  const before = service.calls.length;
  await expect(
    recovery.recover({
      expectedVersion: version,
      confirmOffline: true,
      signal: controller.signal,
      validate: async (reader) => {
        await verifyOfflineRecovery(reader);
        controller.abort();
      },
    }),
  ).rejects.toThrow();
  expect(service.calls.slice(before).some((command) => command instanceof PutObjectCommand)).toBe(
    false,
  );
  expect((await recovery.inspect()).state).toBe("active");
});
