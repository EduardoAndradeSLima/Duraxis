import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, mkdir, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { S3OwnershipRecovery, S3StorageDriver } from "../../../index.js";
import { ownershipHttpServer } from "../ownership-http-server.js";

it.skipIf(!process.env.DURAXIS_NEST_CLI).each(["exclusive", "shared"] as const)(
  "qualifies %s cooperative and forced restarts with the actual Nest CLI watch runner",
  async (ownership) => {
    const server = await ownershipHttpServer();
    const root = await mkdtemp(join(tmpdir(), "duraxis-nest-watch-"));
    const require = createRequire(import.meta.url);
    const nestCli = process.env.DURAXIS_NEST_CLI!;
    const cliRequire = createRequire(nestCli);
    const options = {
      ownership,
      bucket: "watch-test",
      prefix: "original",
      client: {
        region: "us-east-1",
        endpoint: server.endpoint,
        forcePathStyle: true,
        credentials: { accessKeyId: "local", secretAccessKey: "local" },
      },
    };
    let runner: ReturnType<typeof spawn> | undefined;
    let applicationPid: number | undefined;
    let log = "";
    const waitFor = async (pattern: RegExp, offset = 0) => {
      const deadline = Date.now() + 40000;
      while (Date.now() < deadline) {
        const match = pattern.exec(log.slice(offset));
        if (match) return match;
        if (runner?.exitCode !== null) throw new Error(`Watch runner exited: ${log.slice(-4000)}`);
        await delay(25);
      }
      throw new Error(`Watch deadline exceeded: ${log.slice(-4000)}`);
    };
    const stopRunner = async () => {
      if (applicationPid) {
        try {
          process.kill(applicationPid, "SIGKILL");
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== "ESRCH") throw cause;
        }
        applicationPid = undefined;
      }
      if (runner && runner.exitCode === null && runner.signalCode === null) {
        const exit = once(runner, "exit");
        runner.kill("SIGKILL");
        await exit;
      }
    };
    const startRunner = () => {
      runner = spawn(process.execPath, [nestCli, "start", "--watch", "--preserveWatchOutput"], {
        cwd: root,
        stdio: ["pipe", "pipe", "pipe"],
      });
      runner.stdout?.on("data", (chunk) => {
        log += String(chunk);
      });
      runner.stderr?.on("data", (chunk) => {
        log += String(chunk);
      });
    };
    try {
      await mkdir(join(root, "src"));
      await mkdir(join(root, "node_modules/@duraxis"), { recursive: true });
      await mkdir(join(root, "node_modules/@nestjs"), { recursive: true });
      await mkdir(join(root, "node_modules/@types"), { recursive: true });
      const link = (source: string, target: string) =>
        symlink(source, target, process.platform === "win32" ? "junction" : "dir");
      for (const name of ["core", "nestjs", "storage-s3"])
        await link(
          resolve(import.meta.dirname, "../../../../..", name),
          join(root, "node_modules/@duraxis", name),
        );
      for (const name of ["core", "common"])
        await link(
          dirname(require.resolve(`@nestjs/${name}/package.json`)),
          join(root, "node_modules/@nestjs", name),
        );
      await link(
        dirname(require.resolve("reflect-metadata")),
        join(root, "node_modules/reflect-metadata"),
      );
      await link(
        dirname(cliRequire.resolve("typescript/package.json")),
        join(root, "node_modules/typescript"),
      );
      await link(
        dirname(require.resolve("@types/node/package.json")),
        join(root, "node_modules/@types/node"),
      );
      await writeFile(join(root, "package.json"), '{"type":"module"}');
      await writeFile(
        join(root, "nest-cli.json"),
        JSON.stringify({ sourceRoot: "src", compilerOptions: { tsConfigPath: "tsconfig.json" } }),
      );
      await writeFile(
        join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ES2023",
            module: "NodeNext",
            moduleResolution: "NodeNext",
            outDir: "dist",
            rootDir: "src",
            skipLibCheck: true,
            types: ["node"],
            experimentalDecorators: true,
            emitDecoratorMetadata: true,
          },
          include: ["src/**/*.ts"],
        }),
      );
      const source = `import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { DuraxisDatabase } from "@duraxis/core";
import { DuraxisModule, getDuraxisDatabaseToken, withDuraxisBootstrap } from "@duraxis/nestjs";
import { S3StorageDriver } from "@duraxis/storage-s3";
class App {}
Module({imports:[DuraxisModule.forRoot({driver:()=>new S3StorageDriver(${JSON.stringify(options)}),entities:[]})]})(App);
try {
 await withDuraxisBootstrap(async()=>{
  const app=await NestFactory.createApplicationContext(App,{abortOnError:false,logger:false});
  app.enableShutdownHooks();
  const db=app.get<DuraxisDatabase>(getDuraxisDatabaseToken());
  await db.transaction(tx=>tx.put("retained",new Uint8Array([7])));
  const timer=setInterval(()=>{},1000);
  process.stdin.on("data",async chunk=>{if(String(chunk).includes("close")){await app.close();clearInterval(timer);process.stdin.destroy();}});
  console.log("DURAXIS_READY:"+process.pid);
 });
} catch(error) {console.log("DURAXIS_FAILED:"+(error as {code?:string}).code);process.exitCode=1;}
`;
      await writeFile(join(root, "src/main.ts"), source);
      await writeFile(
        join(root, "duraxis.config.mjs"),
        `import {S3StorageDriver} from "@duraxis/storage-s3";export default {driver:()=>new S3StorageDriver(${JSON.stringify(options)})};`,
      );
      startRunner();
      applicationPid = Number((await waitFor(/DURAXIS_READY:(\d+)/))[1]);
      let offset = log.length;
      runner!.stdin!.write("close\n");
      await waitFor(/application exited with code 0/i, offset);
      applicationPid = undefined;
      const admin = new S3OwnershipRecovery(options);
      try {
        expect((await admin.inspect()).state).toBe(ownership === "shared" ? "shared" : "released");
      } finally {
        await admin.close();
      }
      offset = log.length;
      await writeFile(join(root, "src/main.ts"), source + "\n// cooperative watch restart\n");
      applicationPid = Number((await waitFor(/DURAXIS_READY:(\d+)/, offset))[1]);
      offset = log.length;
      if (process.platform === "win32") {
        // Nest CLI's actual Windows taskkill /F restart is forced termination.
        await writeFile(join(root, "src/main.ts"), source + "\n// forced Windows watch restart\n");
        if (ownership === "shared")
          applicationPid = Number((await waitFor(/DURAXIS_READY:(\d+)/, offset))[1]);
        else {
          await waitFor(/DURAXIS_FAILED:OWNERSHIP_CONFLICT/, offset);
          applicationPid = undefined;
        }
      } else {
        process.kill(applicationPid, "SIGKILL");
        applicationPid = undefined;
        await waitFor(/terminated by SIGKILL|application exited with code 137/i, offset);
        if (ownership === "shared") {
          offset = log.length;
          await writeFile(
            join(root, "src/main.ts"),
            source + "\n// reopen forced shared runtime\n",
          );
          applicationPid = Number((await waitFor(/DURAXIS_READY:(\d+)/, offset))[1]);
        }
      }
      await stopRunner(); // Disable restart policy before claiming offline isolation.
      const bin = resolve(import.meta.dirname, "../../../../../cli/dist/bin.js");
      const execute = promisify(execFile);
      const status = JSON.parse(
        (await execute(process.execPath, [bin, "ownership:status", "--json"], { cwd: root }))
          .stdout,
      ) as { state: string; version: string };
      expect(status.state).toBe(ownership === "shared" ? "shared" : "active");
      if (ownership === "exclusive") {
        await execute(
          process.execPath,
          [
            bin,
            "ownership:recover",
            "--expected-version",
            status.version,
            "--confirm-offline",
            "--yes",
            "--json",
          ],
          { cwd: root },
        );
      }
      offset = log.length;
      startRunner();
      applicationPid = Number((await waitFor(/DURAXIS_READY:(\d+)/, offset))[1]);
      offset = log.length;
      runner!.stdin!.write("close\n");
      await waitFor(/application exited with code 0/i, offset);
      applicationPid = undefined;
      await stopRunner();
      const db = new DuraxisDatabase({ storage: new S3StorageDriver(options) });
      try {
        await db.verifyIntegrity();
        await db.transaction(async (tx) =>
          expect(await tx.get("retained")).toEqual(new Uint8Array([7])),
        );
      } finally {
        await db.close({ closeStorage: true });
      }
    } finally {
      await stopRunner();
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  120000,
);
