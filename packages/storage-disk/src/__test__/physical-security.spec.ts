import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, readFile, writeFile, link, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { AsyncDiskStorageDriver } from "../async-disk-storage.driver.js";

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

it.each(["hardlink", "symlink", "directory"])("rejects physical %s aliases", async (mode) => {
  const { driver, directory, path } = await fixture();
  const outside = join(directory, "outside");
  await writeFile(outside, await readFile(path));
  await rm(path);
  if (mode == "hardlink") await link(outside, path);
  else if (mode == "symlink") await symlink(outside, path);
  else await mkdir(path);
  await expect(driver.get("key")).rejects.toMatchObject({ code: "CORRUPTION" });
});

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
