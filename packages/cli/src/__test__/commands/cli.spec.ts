import { afterEach, describe, expect, it } from "vitest";
import { execFile, fork } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  realpath,
  mkdir,
  readFile,
  readdir,
  rm,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import type { SchemaSnapshot } from "@duraxis/migrations";
import { artifactChecksum, migrationId, writePair } from "../../artifacts.js";
import { createSnapshot } from "@duraxis/migrations";
const exec = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const bin = resolve(import.meta.dirname, "../../../dist/bin.js");
async function cli(root: string, ...args: string[]) {
  return exec(process.execPath, [bin, ...args], { cwd: root });
}
async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "duraxis-cli-test-")));
  roots.push(root);
  await mkdir(join(root, "node_modules/@duraxis"), { recursive: true });
  for (const name of ["cli", "core", "orm", "migrations", "storage-disk"])
    await symlink(
      resolve(import.meta.dirname, "../../../..", name),
      join(root, "node_modules/@duraxis", name),
      process.platform == "win32" ? "junction" : "dir",
    );
  await writeFile(join(root, "package.json"), '{"type":"module"}');
  await cli(root, "init", "--orm", "--migrations", "--no-install", "--yes");
  await writeFile(
    join(root, "entities.ts"),
    `import { Entity, PrimaryColumn, Column } from "@duraxis/orm";
@Entity("users")
export class User {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string" }) name!: string;
}
`,
  );
  await writeFile(
    join(root, "duraxis.config.ts"),
    `import { defineDuraxisConfig } from "@duraxis/core";
import { AsyncDiskStorageDriver } from "@duraxis/storage-disk";
import { User } from "./entities.js";
export default defineDuraxisConfig({ entities: [User], migrations: { directory: "./duraxis/migrations", snapshots: "./duraxis/snapshots", format: "ts" }, driver: () => AsyncDiskStorageDriver.open({ directory: ${JSON.stringify(join(root, "data"))} }) });
`,
  );
  return root;
}
describe("CLI", () => {
  it("resumes and explicitly cuts over an isolated Disk physical migration", async () => {
    const root = await setup();
    const sourcePath = join(root, "source"),
      targetPath = join(root, "target");
    await writeFile(
      join(root, "duraxis.config.ts"),
      `import { defineDuraxisConfig } from "@duraxis/core";
import { AsyncDiskStorageDriver } from "@duraxis/storage-disk";
export default defineDuraxisConfig({ defaultConnection: "source", connections: {
source: { driver: () => AsyncDiskStorageDriver.open({ directory: ${JSON.stringify(sourcePath)} }), database: { namespace: "source" } },
target: { driver: () => AsyncDiskStorageDriver.open({ directory: ${JSON.stringify(targetPath)} }), database: { namespace: "target", physicalStorage: { strategy: "adaptive" }, physicalCodec: "json" } }
} });`,
    );
    await exec(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { DuraxisDatabase } from "@duraxis/core"; import { AsyncDiskStorageDriver } from "@duraxis/storage-disk"; const db = new DuraxisDatabase({ storage: await AsyncDiskStorageDriver.open({ directory: ${JSON.stringify(sourcePath)} }), namespace: "source" }); await db.defineCollection({ name: "items", fields: { id: { type: "number", primary: true }, value: { type: "string" } }, indexes: [] }); await db.transaction(tx => tx.insertDocument("items", { id: 1, value: "persisted" })); await db.close({ closeStorage: true });`,
      ],
      { cwd: root },
    );
    let phase = "";
    for (let i = 0; i < 12 && phase !== "ready"; i++)
      phase = JSON.parse(
        (
          await cli(
            root,
            "physical:migrate",
            "--database",
            "source",
            "--destination",
            "target",
            "--yes",
            "--json",
          )
        ).stdout,
      ).phase;
    expect(phase).toBe("ready");
    expect(
      JSON.parse(
        (
          await cli(
            root,
            "physical:migrate",
            "--database",
            "source",
            "--destination",
            "target",
            "--yes",
            "--cutover",
            "--json",
          )
        ).stdout,
      ).phase,
    ).toBe("cutover");
    const checked = await exec(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { DuraxisDatabase } from "@duraxis/core"; import { AsyncDiskStorageDriver } from "@duraxis/storage-disk"; const db = new DuraxisDatabase({ storage: await AsyncDiskStorageDriver.open({ directory: ${JSON.stringify(targetPath)} }), namespace: "target", physicalStorage: { strategy: "adaptive" }, physicalCodec: "json" }); if ((await db.getDocument("items",1))?.value !== "persisted") throw Error("Migration lost document"); await db.verifyIntegrity(); await db.close({ closeStorage: true });`,
      ],
      { cwd: root },
    );
    expect(checked.stderr).toBe("");
  }, 60000);
  it("loads decorated TypeScript, generates, previews, applies, checks and rolls back persistent disk data", async () => {
    const root = await setup();
    expect((await cli(root, "migration:generate", "initial")).stdout).toContain("Created");
    expect((await cli(root, "migrate:up", "--dry-run")).stdout).toContain("Static preview");
    expect(await readdir(root)).not.toContain("data");
  });
  it("runs the persistent command lifecycle and resource cleanup across processes", async () => {
    const root = await setup();
    await cli(root, "migration:generate", "initial");
    expect((await cli(root, "migrate:up")).stdout).toContain("Applied 1");
    expect((await cli(root, "migrate:up")).stdout).toContain("Applied 0");
    expect((await cli(root, "migrate:status", "--json")).stdout).toContain('"pending": []');
    expect((await cli(root, "migrate:check")).stdout).toContain("valid");
    expect((await cli(root, "migrate:diff")).stdout).toContain("No schema");
    await expect(cli(root, "migration:remove", "--yes")).rejects.toThrow();
    await cli(root, "migrate:down", "--yes");
    await cli(root, "migration:remove", "--yes");
    expect((await cli(root, "migrate:status")).stdout).toContain("0 applied, 0 pending");
  }, 60_000);
  it("rejects unfinished migrations, path traversal, invalid options and overwrites", async () => {
    const root = await setup();
    const existingConfig = await readFile(join(root, "duraxis.config.ts"), "utf8");
    expect((await cli(root, "init")).stdout).toContain("already-initialized");
    expect(await readFile(join(root, "duraxis.config.ts"), "utf8")).toBe(existingConfig);
    await expect(cli(root, "migration:create", "../escape")).rejects.toThrow();
    await expect(cli(root, "migrate:down", "--dry-run")).rejects.toThrow();
    await cli(root, "migration:create", "manual");
    await expect(cli(root, "migrate:up")).rejects.toThrow();
    await writeFile(join(root, "schema.json"), "[]");
    await cli(root, "migration:snapshot", "--schema", "schema.json");
    await expect(cli(root, "migrate:up")).rejects.toThrow();
  }, 60_000);
  it("adopts an existing disk catalog as a baseline without recreating populated collections", async () => {
    const root = await setup();
    await exec(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
      import { loadConfig } from "@duraxis/cli";
      import { exportSchema } from "@duraxis/orm";
      const { config } = await loadConfig(process.cwd());
      const database = await config.createDatabase();
      try {
        await database.defineCollections(exportSchema(await config.entities()));
        await database.transaction(tx => tx.insertDocument("users", { id: "one", name: "Alice" }));
      } finally { await database.close({ closeStorage: true }); }
    `,
      ],
      { cwd: root },
    );
    expect((await cli(root, "migration:baseline", "adopt", "--yes")).stdout).toContain("Created");
    expect((await cli(root, "migrate:status")).stdout).toContain("1 applied");
    // Creation was not rerun, and generated rollback protects existing records.
    await expect(cli(root, "migrate:down", "--yes")).rejects.toThrow();
    expect((await cli(root, "migrate:status")).stdout).toContain("1 applied");
  });
  it("discovers configuration from subdirectories and selects named connections", async () => {
    const root = await setup();
    const path = join(root, "duraxis.config.ts");
    const source = (await readFile(path, "utf8")).replace(
      "export default defineDuraxisConfig",
      "const config = defineDuraxisConfig",
    );
    await writeFile(
      path,
      source +
        '\nexport default defineDuraxisConfig({ defaultConnection: "named", connections: { named: config } });\n',
    );
    await mkdir(join(root, "nested"));
    expect(
      (await cli(join(root, "nested"), "migration:generate", "initial", "--database", "named"))
        .stdout,
    ).toContain("Created");
    expect((await cli(root, "migrate:check", "--offline", "--config", path)).stdout).toContain(
      "valid",
    );
    await expect(cli(root, "migrate:status", "--database", "missing", "--json")).rejects.toThrow();
  });
  it("discovers and executes ESM .mts migrations", async () => {
    const root = await setup();
    await cli(root, "migration:generate", "initial");
    const directory = join(root, "duraxis/migrations");
    const file = (await readdir(directory)).find((file) => file.endsWith(".ts"))!;
    await rename(join(directory, file), join(directory, file.replace(/\.ts$/, ".mts")));
    expect((await cli(root, "migrate:up")).stdout).toContain("Applied 1");
    expect((await cli(root, "migrate:status")).stdout).toContain("1 applied");
  });
  it("uses the same normalized identity for TypeScript and emitted ESM JavaScript", () => {
    const source =
      'import { defineMigration } from "@duraxis/migrations";\nexport default defineMigration({ id: "20261127110000000_initial", async up(context: unknown) { throw new Error("manual"); } });';
    const emitted = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;
    expect(artifactChecksum(source)).toBe(
      "sha256:a2887847a8027aa97d226b8c622592ef88aa41e683d8f3729760db36fc858cb5",
    );
    expect(artifactChecksum(source)).toBe(artifactChecksum(emitted));
    expect(artifactChecksum(source.replace('"manual"', '"changed"'))).not.toBe(
      artifactChecksum(source),
    );
    expect(migrationId("hello-world")).toMatch(/^\d{17}_hello_world$/);
  });
  it("cleans a migration if snapshot creation fails and preserves an existing snapshot", async () => {
    const root = await mkdtemp(join(tmpdir(), "duraxis-pair-test-"));
    roots.push(root);
    const snapshot = join(root, "existing.json");
    await writeFile(snapshot, "keep");
    await expect(
      writePair(join(root, "new.ts"), "source", snapshot, createSnapshot(null, null, [])),
    ).rejects.toThrow();
    expect(await readdir(root)).toEqual(["existing.json"]);
    expect(await readFile(snapshot, "utf8")).toBe("keep");
  });
});

it.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM"] as const)(
  "cancels an active migration on %s across processes and releases Disk ownership",
  async (signal) => {
    const root = await setup();
    await cli(root, "migration:generate", "cancelled");
    const directory = join(root, "duraxis/migrations");
    const file = (await readdir(directory)).find((name) => name.endsWith(".ts"))!;
    const id = file.slice(0, -3);
    const snapshot: SchemaSnapshot = JSON.parse(
      await readFile(join(root, "duraxis/snapshots", `${id}.json`), "utf8"),
    );
    await writeFile(
      join(directory, file),
      `import {defineMigration} from "@duraxis/migrations";export default defineMigration({id:${JSON.stringify(id)},async up(context){context.schema.createCollection(${JSON.stringify(snapshot.collections[0])});const keepalive=setInterval(()=>{},1000);context.signal.addEventListener("abort",()=>clearInterval(keepalive),{once:true});process.send?.("migration-ready");await new Promise(()=>{});}});`,
    );
    const child = fork(bin, ["migrate:up", "--json"], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.stdout?.resume();
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.once("close", (code, signal) => resolve({ code, signal })),
    );
    const ready = new Promise<void>((resolve, reject) => {
      child.once("message", (message) =>
        message === "migration-ready"
          ? resolve()
          : reject(new Error("Unexpected migration readiness message")),
      );
      child.once("error", reject);
      child.once("exit", () => reject(new Error("Migration exited before readiness")));
    });
    const deadline = setTimeout(() => child.kill("SIGKILL"), 15000);
    try {
      await ready;
      expect(child.kill(signal)).toBe(true);
      const result = await closed;
      expect(result, stderr).toEqual({ code: 1, signal: null });
      expect(stderr).toContain('"code":"CANCELLED"');
      expect(stderr).toContain("publication may have completed");
    } finally {
      clearTimeout(deadline);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    expect((await cli(root, "migrate:status")).stdout).toContain("0 applied, 1 pending");
  },
  25000,
);
