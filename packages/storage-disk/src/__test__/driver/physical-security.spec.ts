import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, readFile, writeFile, link, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { cp } from "node:fs/promises";
import { AsyncDiskStorageDriver } from "../../async-disk-storage.driver.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "duraxis-physical-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const driver = await AsyncDiskStorageDriver.open({ directory, maxObjectBytes: 1024 });
  cleanups.push(() => driver.close());
  const result = await driver.put("key", new Uint8Array([1, 2, 3]), {
    condition: { type: "if-absent" },
  });
  if (!result.success) throw new Error("write failed");
  const hash = createHash("sha256").update("key").digest("hex");
  return {
    driver,
    directory,
    path: join(directory, "objects", hash.slice(0, 2), `${hash}.${result.version}.obj`),
  };
}

it.each(["truncate", "oversize", "length", "payload"])(
  "rejects %s physical files through bounded descriptor reads",
  async (mode) => {
    const { driver, path } = await fixture();
    let data = await readFile(path);
    if (mode == "truncate") data = data.subarray(0, data.length - 1);
    if (mode == "oversize") data = Buffer.concat([data, Buffer.alloc(32 * 1024)]);
    if (mode == "length") data.writeUInt32BE(0xffffffff, 8);
    if (mode == "payload") data[data.length - 1] ^= 1;
    await writeFile(path, data);
    await expect(driver.get("key")).rejects.toMatchObject({ code: "CORRUPTION" });
    await expect(driver.get("key", { maxBytes: 2 })).rejects.toMatchObject({
      code: "RESOURCE_LIMIT",
    });
  },
);

it.for(["hardlink", "symlink", "directory"])(
  "rejects physical %s aliases",
  async (mode, { skip }) => {
    const { driver, directory, path } = await fixture();
    const outside = join(directory, "outside");
    await writeFile(outside, await readFile(path));
    await rm(path);
    if (mode == "hardlink") await link(outside, path);
    else if (mode == "symlink") {
      try {
        await symlink(outside, path, "file");
      } catch (error) {
        if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM")
          skip("Windows denied permission to create a file symlink");
        throw error;
      }
    } else await mkdir(path);
    await expect(driver.get("key")).rejects.toMatchObject({ code: "CORRUPTION" });
  },
);

it("does not repeat shard entry synchronization for a durable directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "duraxis-directory-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const points: string[] = [];
  const driver = await AsyncDiskStorageDriver.open({
    directory,
    faultInjector(point, context) {
      if (context.operation == "put") points.push(point);
    },
  });
  cleanups.push(() => driver.close());
  const first = await driver.put("key", new Uint8Array([1]), { condition: { type: "if-absent" } });
  expect(points.indexOf("after-directory-sync")).toBeLessThan(
    points.indexOf("after-journal-write"),
  );
  points.length = 0;
  if (!first.success) throw new Error("write failed");
  await driver.put("key", new Uint8Array([2]), {
    condition: { type: "if-version", version: first.version },
  });
  expect(points).not.toContain("after-directory-sync");
  expect(points).toContain("after-object-directory-sync");
});

it("counts physical bytes, including envelopes and reads rejected by integrity checks", async () => {
  const { driver, path } = await fixture();
  const bytes = await readFile(path);
  const before = driver.getMetrics().bytesRead;
  await driver.get("key");
  expect(driver.getMetrics().bytesRead - before).toBe(bytes.length);
  bytes[bytes.length - 1] ^= 1;
  await writeFile(path, bytes);
  await expect(driver.get("key")).rejects.toMatchObject({ code: "CORRUPTION" });
  expect(driver.getMetrics().bytesRead - before).toBe(bytes.length * 2);
  await expect(driver.get("key", { maxBytes: 2 })).rejects.toMatchObject({
    code: "RESOURCE_LIMIT",
  });
  expect(driver.getMetrics().bytesRead - before).toBe(bytes.length * 2);
});

it.each([
  "after-object-sync",
  "after-object-publish",
  "after-object-directory-sync",
  "after-journal-write",
  "after-journal-sync",
] as const)(
  "preserves acknowledged data and outcomes across an injected I/O failure at %s",
  async (target) => {
    const directory = await mkdtemp(join(tmpdir(), "duraxis-io-fault-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    let armed = false;
    const driver = await AsyncDiskStorageDriver.open({
      directory,
      faultInjector(point, context) {
        if (armed && point === target && context.operation === "put") {
          armed = false;
          throw Object.assign(new Error("injected I/O error"), { code: "EIO" });
        }
      },
    });
    const db = new DuraxisDatabase({ storage: driver });
    let id = "";
    await db.transaction((tx) => {
      id = tx.id;
      return tx.put("acknowledged", new Uint8Array([9]));
    });
    armed = true;
    await expect(
      driver.put("interrupted", new Uint8Array([3]), { condition: { type: "if-absent" } }),
    ).rejects.toThrow();
    await db.close({ closeStorage: true });
    const reopened = await AsyncDiskStorageDriver.open({ directory });
    const restored = new DuraxisDatabase({ storage: reopened });
    try {
      expect(await restored.getCommitStatus(id)).toBe("committed");
      await restored.transaction(async (tx) =>
        expect(await tx.get("acknowledged")).toEqual(new Uint8Array([9])),
      );
      await restored.verifyIntegrity();
    } finally {
      await restored.close({ closeStorage: true });
    }
  },
);

it("restores a closed complete Disk backup preserving data, versions and authoritative outcomes", async () => {
  const root = await mkdtemp(join(tmpdir(), "duraxis-backup-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const source = await AsyncDiskStorageDriver.open({ directory: join(root, "source") });
  const db = new DuraxisDatabase({ storage: source });
  let id = "";
  await db.transaction((tx) => {
    id = tx.id;
    return tx.put("backed-up", new Uint8Array([6]));
  });
  await db.checkpointHistory();
  await db.close({ closeStorage: true });
  await cp(join(root, "source"), join(root, "backup"), {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
  const target = await AsyncDiskStorageDriver.open({ directory: join(root, "backup") });
  const restored = new DuraxisDatabase({ storage: target });
  try {
    await restored.verifyIntegrity();
    expect(await restored.getCommitStatus(id)).toBe("committed");
    await restored.transaction(async (tx) =>
      expect(await tx.get("backed-up")).toEqual(new Uint8Array([6])),
    );
    await restored.transaction((tx) => tx.put("after-restore", new Uint8Array([7])));
  } finally {
    await restored.close({ closeStorage: true });
  }
});
