import { mkdtemp, writeFile, rm, mkdir, symlink, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { runCLI } from "../../cli.js";

const roots: string[] = [];
afterEach(async () => {
  Reflect.deleteProperty(globalThis, "ownershipReady");
  Reflect.deleteProperty(globalThis, "ownershipGate");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function setup(source: string, extension = "mjs") {
  const root = await mkdtemp(join(tmpdir(), "duraxis-ownership-cli-"));
  roots.push(root);
  await writeFile(join(root, "package.json"), '{"type":"module"}');
  await writeFile(join(root, `duraxis.config.${extension}`), source);
  return root;
}
async function invoke(root: string, ...args: string[]) {
  const out: string[] = [],
    errors: string[] = [];
  const code = await runCLI([...args, "--json"], {
    cwd: root,
    out: (value) => out.push(value),
    error: (value) => errors.push(value),
  });
  return { code, out: out.join("\n"), errors: errors.join("\n") };
}
const memory = pathToFileURL(
  resolve(import.meta.dirname, "../../../../storage-memory/dist/index.js"),
).href;

it("rejects Memory without loading an S3 dependency and rejects invalid options before configuration", async () => {
  const root = await setup(
    `import { MemoryStorageDriver } from ${JSON.stringify(memory)}; export default { driver: () => new MemoryStorageDriver() };`,
  );
  const status = await invoke(root, "ownership:status");
  expect(status.code).toBe(1);
  expect(JSON.parse(status.errors).error.code).toBe("UNSUPPORTED_DRIVER");
  expect((await invoke(root, "ownership:recover")).errors).toContain("--expected-version");
  expect((await invoke(root, "ownership:recover", "--dry-run", "--yes")).errors).toContain(
    "Dry-run does not accept",
  );
  expect((await invoke(root, "ownership:status", "--confirm-offline")).errors).toContain(
    "not supported",
  );
});

it("rejects a statically configured Disk factory before creating storage files", async () => {
  const root = await setup(
    'import { AsyncDiskStorageDriver } from "@duraxis/storage-disk"; export default { driver: context => AsyncDiskStorageDriver.open({ directory: context.resolvePath("./data") }) };',
  );
  await mkdir(join(root, "node_modules/@duraxis"), { recursive: true });
  await symlink(
    resolve(import.meta.dirname, "../../../../storage-disk"),
    join(root, "node_modules/@duraxis/storage-disk"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const result = await invoke(root, "ownership:status");
  expect(JSON.parse(result.errors).error.code).toBe("UNSUPPORTED_DRIVER");
  await expect(access(join(root, "data"))).rejects.toThrow();
});

it("redacts configuration/factory error details from structured diagnostics", async () => {
  const root = await setup(
    'throw new Error("secret-password credential signed-url"); export default { driver: () => undefined };',
  );
  const result = await invoke(root, "ownership:status");
  expect(result.code).toBe(1);
  expect(result.errors).not.toContain("secret-password");
  expect(result.errors).toContain("inspect ownership again");
});

it.each(["SIGINT", "SIGTERM"] as const)(
  "cancels on %s and removes the CLI's handlers on every platform",
  async (signal) => {
    let ready!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    Reflect.set(globalThis, "ownershipReady", ready);
    Reflect.set(
      globalThis,
      "ownershipGate",
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const root = await setup(
      `import { MemoryStorageDriver } from ${JSON.stringify(memory)}; globalThis.ownershipReady(); await globalThis.ownershipGate; export default { driver: () => new MemoryStorageDriver() };`,
    );
    const before = {
      SIGINT: process.listenerCount("SIGINT"),
      SIGTERM: process.listenerCount("SIGTERM"),
    };
    const pending = invoke(root, "ownership:status");
    await started;
    process.emit(signal);
    release();
    expect(JSON.parse((await pending).errors).error.code).toBe("CANCELLED");
    expect(process.listenerCount("SIGINT")).toBe(before.SIGINT);
    expect(process.listenerCount("SIGTERM")).toBe(before.SIGTERM);
  },
);
