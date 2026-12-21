import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, rm, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { MigrationRunner, defineMigration, checksum, createSnapshot } from "@duraxis/migrations";
import { S3StorageDriver } from "../../../index.js";
import { ownershipHttpServer } from "../ownership-http-server.js";

const execute = promisify(execFile);
it.each(["exclusive", "shared"] as const)(
  "reopens crashed %s Nest processes, preserving migrations, indexes, sequences and outcomes",
  async (ownership) => {
    const server = await ownershipHttpServer();
    const root = await mkdtemp(join(tmpdir(), "duraxis-ownership-"));
    const options = {
      ownership,
      bucket: "crash-test",
      prefix: "same-prefix",
      client: {
        region: "us-east-1",
        endpoint: server.endpoint,
        forcePathStyle: true,
        credentials: { accessKeyId: "local", secretAccessKey: "local" },
      },
    };
    const core = new URL("../../../../../core/dist/index.js", import.meta.url).href;
    const s3 = new URL("../../../../dist/index.js", import.meta.url).href;
    const nest = new URL("../../../../../nestjs/dist/index.js", import.meta.url).href;
    const require = createRequire(import.meta.url);
    const nodeModule = (name: string) => pathToFileURL(require.resolve(name)).href;
    const bin = resolve(import.meta.dirname, "../../../../../cli/dist/bin.js");
    const schema = {
      name: "records",
      fields: {
        id: { type: "number" as const, primary: true, generated: "increment" as const },
        value: { type: "number" as const },
      },
      indexes: [{ name: "by_value", field: "value", unique: false }],
    };
    const id = "20261209100000000_initial";
    const artifact = {
      migration: defineMigration({
        id,
        up(context) {
          context.schema.createCollection(schema);
        },
        down(context) {
          context.schema.dropCollection("records");
        },
      }),
      checksum: checksum("ownership-crash"),
      snapshot: createSnapshot(id, null, [schema]),
    };
    let child: ReturnType<typeof spawn> | undefined;
    try {
      const initial = new DuraxisDatabase({ storage: new S3StorageDriver(options) });
      await new MigrationRunner(initial, [artifact]).up();
      await initial.close({ closeStorage: true });
      await writeFile(join(root, "package.json"), '{"type":"module"}');
      await mkdir(join(root, "node_modules/@duraxis"), { recursive: true });
      await symlink(
        resolve(import.meta.dirname, "../../../.."),
        join(root, "node_modules/@duraxis/storage-s3"),
        process.platform === "win32" ? "junction" : "dir",
      );
      await writeFile(
        join(root, "duraxis.config.mjs"),
        `import { S3StorageDriver } from "@duraxis/storage-s3"; export default { defaultConnection: "primary", connections: { primary: { driver: () => new S3StorageDriver(${JSON.stringify(options)}), database: { namespace: "__duraxis/v1" } } } };`,
      );
      const script = `
      import ${JSON.stringify(nodeModule("reflect-metadata"))};
      import { Module } from ${JSON.stringify(nodeModule("@nestjs/common"))};
      import { NestFactory } from ${JSON.stringify(nodeModule("@nestjs/core"))};
      import { DuraxisModule, getDuraxisDatabaseToken, withDuraxisBootstrap } from ${JSON.stringify(nest)};
      import { S3StorageDriver } from ${JSON.stringify(s3)};
      class App {};
      const config = { driver: () => new S3StorageDriver(${JSON.stringify(options)}), entities: [] };
      Module({ imports: [${ownership === "shared" ? "DuraxisModule.forRootAsync({useFactory:async()=>config})" : "DuraxisModule.forRoot(config)"}] })(App);
      const app = await withDuraxisBootstrap(() => NestFactory.createApplicationContext(App, { logger: false, abortOnError: false }));
      app.enableShutdownHooks();
      const db = app.get(getDuraxisDatabaseToken());
      let transactionId, inserted;
      await db.transaction(async tx => { transactionId = tx.id; inserted = await tx.insertDocument("records", { value: 77 }); });
      await db.verifyIntegrity();
      const keepalive = setInterval(() => {}, 1000);
      process.on("message", async message => {
        if (message === "close") {
          await app.close();
          clearInterval(keepalive);
          process.disconnect();
        }
      });
      process.send({ transactionId, insertedId: inserted.id });
    `;
      child = spawn(process.execPath, ["--input-type=module", "-e", script], {
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      });
      let stderr = "";
      child.stderr?.on("data", (chunk) => {
        stderr += String(chunk);
      });
      const ready = once(child, "message");
      const exitedEarly = once(child, "exit").then(() => {
        throw new Error(`Child exited before ready: ${stderr}`);
      });
      const [{ transactionId }] = (await Promise.race([ready, exitedEarly])) as [
        { transactionId: string },
      ];
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
      if (ownership === "exclusive") {
        const blocked = new S3StorageDriver(options);
        await expect(blocked.get("key")).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
        await blocked.close();
        const cli = (...args: string[]) =>
          execute(process.execPath, [bin, ...args, "--database", "primary", "--json"], {
            cwd: root,
          });
        const before = new Map(server.service.entries);
        const status = JSON.parse((await cli("ownership:status")).stdout) as {
          version: string;
          state: string;
        };
        expect(status.state).toBe("active");
        expect(JSON.parse((await cli("ownership:recover", "--dry-run")).stdout)).toMatchObject({
          dryRun: true,
          validated: true,
        });
        expect(server.service.entries).toEqual(before);
        await cli(
          "ownership:recover",
          "--expected-version",
          status.version,
          "--confirm-offline",
          "--yes",
        );
        for (const [key, entry] of before)
          if (!key.endsWith("/runtime")) expect(server.service.entries.get(key)).toEqual(entry);
      }
      // Cooperative watch restarts use the same namespace on Windows and Linux.
      for (const expectedId of ownership === "shared" ? [2, 3, 4] : [2, 3]) {
        child = spawn(process.execPath, ["--input-type=module", "-e", script], {
          stdio: ["ignore", "ignore", "pipe", "ipc"],
        });
        const [[message]] = await Promise.all([once(child, "message")]);
        expect(message).toMatchObject({ insertedId: expectedId });
        const stopped = once(child, "exit");
        if (ownership === "shared" && expectedId < 4) {
          child.kill("SIGKILL");
          await stopped;
        } else {
          child.send("close");
          expect((await stopped)[0]).toBe(0);
        }
      }
      const reopened = new DuraxisDatabase({ storage: new S3StorageDriver(options) });
      try {
        expect((await new MigrationRunner(reopened, [artifact]).status()).applied).toHaveLength(1);
        expect(await reopened.getCommitStatus(transactionId)).toBe("committed");
        expect((await reopened.getDocument("records", 1))?.value).toBe(77);
        await reopened.verifyIntegrity();
        const inserted = await reopened.transaction((tx) =>
          tx.insertDocument("records", { value: 88 }),
        );
        expect(inserted.id).toBe(ownership === "shared" ? 5 : 4);
      } finally {
        await reopened.close({ closeStorage: true });
      }
      const next = new DuraxisDatabase({ storage: new S3StorageDriver(options) });
      await next.verifyIntegrity();
      await next.close({ closeStorage: true });
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill("SIGKILL");
        await exited;
      }
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  30000,
);
