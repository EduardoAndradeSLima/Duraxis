import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, mkdir, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { expect, it } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { S3OwnershipRecovery, S3StorageDriver } from "../../../index.js";
import { ownershipHttpServer } from "../ownership-http-server.js";

it.each(["SIGINT", "SIGTERM"] as const)(
  "preserves real conditional publication outcomes across %s",
  async (signal) => {
    const server = await ownershipHttpServer();
    const root = await mkdtemp(join(tmpdir(), "duraxis-publication-signal-"));
    let child: ReturnType<typeof spawn> | undefined;
    try {
      await mkdir(join(root, "node_modules/@duraxis"), { recursive: true });
      await symlink(
        resolve(import.meta.dirname, "../../../.."),
        join(root, "node_modules/@duraxis/storage-s3"),
        process.platform === "win32" ? "junction" : "dir",
      );
      await writeFile(join(root, "package.json"), '{"type":"module"}');
      for (const stage of ["before", "validation", "unknown", "success"]) {
        const options = {
          bucket: "signal-test",
          ownership: "exclusive" as const,
          prefix: stage,
          client: {
            region: "us-east-1",
            endpoint: server.endpoint,
            forcePathStyle: true,
            credentials: { accessKeyId: "local", secretAccessKey: "never-expose-this-secret" },
          },
        };
        const db = new DuraxisDatabase({ storage: new S3StorageDriver(options) });
        await db.transaction((tx) => tx.put("retained", new Uint8Array([7])));
        await db.close({ closeStorage: true });
        const admin = new S3OwnershipRecovery(options);
        const { version } = await admin.inspect();
        await admin.close();
        await writeFile(
          join(root, "duraxis.config.mjs"),
          `import {S3StorageDriver} from "@duraxis/storage-s3";export default {driver:()=>new S3StorageDriver(${JSON.stringify(options)})};`,
        );
        let cancelled = false,
          publications = 0;
        const cancel = async () => {
          if (cancelled) return;
          cancelled = true;
          const acknowledged = once(child!, "message", { signal: AbortSignal.timeout(5000) });
          if (process.platform === "win32") child!.send(signal);
          else child!.kill(signal);
          await acknowledged;
        };
        server.service.before = async (command) => {
          if (
            command instanceof GetObjectCommand &&
            ((stage === "before" && command.input.Key?.endsWith("/runtime")) ||
              (stage === "validation" && command.input.Key?.includes("/data/")))
          )
            await cancel();
        };
        server.service.after = async (command) => {
          if (command instanceof PutObjectCommand && command.input.Key?.endsWith("/runtime")) {
            publications++;
            await cancel();
            if (stage === "unknown")
              throw Object.assign(new Error("successful remote mutation; response lost"), {
                code: "ECONNRESET",
              });
          }
        };
        const args = [
          "ownership:recover",
          "--expected-version",
          version,
          "--confirm-offline",
          "--yes",
          "--json",
        ];
        const script = `import {runCLI} from ${JSON.stringify(new URL("../../../../../cli/dist/index.js", import.meta.url).href)};
        process.once(${JSON.stringify(signal)},()=>process.send('cancelled'));
        process.on('message',signal=>process.emit(signal));
        process.exitCode=await runCLI(${JSON.stringify(args)},{cwd:${JSON.stringify(root)}});
        process.disconnect();`;
        child = spawn(
          process.execPath,
          ["--unhandled-rejections=strict", "--input-type=module", "-e", script],
          { stdio: ["ignore", "pipe", "pipe", "ipc"] },
        );
        let output = "",
          errors = "";
        child.stdout!.on("data", (chunk) => {
          output += String(chunk);
        });
        child.stderr!.on("data", (chunk) => {
          errors += String(chunk);
        });
        const [code] = await once(child, "exit", { signal: AbortSignal.timeout(20000) });
        expect(code, errors).toBe(stage === "success" ? 0 : 1);
        if (stage === "success") expect(JSON.parse(output).recovered).toBe(true);
        else
          expect(JSON.parse(errors).error.code).toBe(
            stage === "unknown" ? "OUTCOME_UNKNOWN" : "CANCELLED",
          );
        expect(publications).toBe(["unknown", "success"].includes(stage) ? 1 : 0);
        expect(errors + output).not.toContain("never-expose-this-secret");
        server.service.before = undefined;
        server.service.after = undefined;
      }
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) {
        const exit = once(child, "exit");
        child.kill("SIGKILL");
        await exit;
      }
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  60000,
);
