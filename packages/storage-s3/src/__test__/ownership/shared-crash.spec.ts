import { spawn } from "node:child_process";
import { once } from "node:events";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { DuraxisDatabase } from "@duraxis/core";
import { expect, it } from "vitest";
import { S3StorageDriver } from "../../index.js";
import { ownershipHttpServer } from "./ownership-http-server.js";

it.each([
  "initialization",
  "preparation",
  "immutable",
  "head-before",
  "head-after",
  "shutdown",
  "encrypted-head-before",
  "encrypted-head-after",
])(
  "reopens after forced shared-runtime termination during %s without exposing partial transactions",
  async (scenario) => {
    const encrypted = scenario.startsWith("encrypted-");
    const stage = scenario.replace(/^encrypted-/, "");
    const encryption = encrypted ? { keys: { personal: Buffer.alloc(32, 1) } } : undefined;
    const pending = encrypted ? { id: 2, value: 9, notes: "reserved copy" } : { id: 2, value: 9 };
    const server = await ownershipHttpServer();
    const options = {
      bucket: "shared-crash",
      prefix: stage,
      ownership: "shared" as const,
      client: {
        region: "us-east-1",
        endpoint: server.endpoint,
        forcePathStyle: true,
        credentials: { accessKeyId: "local", secretAccessKey: "local" },
      },
    };
    let child: ReturnType<typeof spawn> | undefined;
    let release!: () => void, ready!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reached = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const baseline = new DuraxisDatabase({ storage: new S3StorageDriver(options), encryption });
    let baselineId = "";
    try {
      if (stage !== "initialization") {
        await baseline.defineCollection({
          name: "rows",
          fields: {
            id: { type: "number", primary: true },
            value: { type: "number" },
            ...(encrypted
              ? { notes: { type: "string" as const, encrypted: { mode: "randomized" as const } } }
              : {}),
          },
          indexes: [{ name: "by_value", field: "value", unique: false }],
        });
        await baseline.transaction(async (tx) => {
          baselineId = tx.id;
          await tx.insertDocument("rows", { id: 1, value: 7 });
        });
      }
      await baseline.close({ closeStorage: true });
      const block = async (command: object) => {
        if (!(command instanceof PutObjectCommand)) return;
        const key = command.input.Key!;
        const selected =
          stage === "initialization"
            ? key.endsWith("/runtime")
            : stage.startsWith("head-")
              ? key.endsWith("/manifest")
              : !key.endsWith("/manifest") && !key.endsWith("/runtime");
        if (!selected) return;
        ready();
        await gate;
        throw Object.assign(new Error("interrupted request"), { code: "ECONNRESET" });
      };
      if (stage === "head-before") server.service.before = block;
      else if (stage !== "preparation") server.service.after = block;
      const script = `
        import {DuraxisDatabase} from ${JSON.stringify(new URL("../../../../core/dist/index.js", import.meta.url).href)};
        import {S3StorageDriver} from ${JSON.stringify(new URL("../../../dist/index.js", import.meta.url).href)};
        const db=new DuraxisDatabase({storage:new S3StorageDriver(${JSON.stringify(options)}),
          encryption:${encrypted ? "{keys:{personal:Buffer.alloc(32,1)}}" : "undefined"}});
        setInterval(()=>{},1000);
        process.on('message',message=>{if(message==='close'){process.send({closing:true});void db.close({closeStorage:true}).catch(()=>{});}});
        ${
          stage === "initialization"
            ? "await db.transaction(tx=>tx.put('initialized',new Uint8Array([1])));"
            : `
          await db.transaction(async tx=>{
            await tx.insertDocument('rows',${JSON.stringify(pending)});
            process.send({prepared:true,id:tx.id});
            ${stage === "preparation" ? "await new Promise(()=>{});" : ""}
          }).catch(()=>{});`
        }
      `;
      child = spawn(
        process.execPath,
        ["--unhandled-rejections=strict", "--input-type=module", "-e", script],
        { stdio: ["ignore", "ignore", "pipe", "ipc"] },
      );
      let transactionId = "",
        errors = "";
      let prepared!: () => void;
      const preparation = new Promise<void>((resolve) => {
        prepared = resolve;
      });
      child.stderr!.on("data", (chunk) => {
        errors += String(chunk);
      });
      child.on("message", (message) => {
        const observed = message as { prepared?: boolean; id?: string };
        if (observed.prepared) {
          transactionId = observed.id!;
          prepared();
          if (stage === "preparation") ready();
        }
      });
      await Promise.race([
        Promise.all([reached, stage === "initialization" ? Promise.resolve() : preparation]),
        once(child, "exit").then(() => {
          throw new Error(`Child exited early: ${errors}`);
        }),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(new Error("Fault point not reached")), 15000);
          timer.unref();
        }),
      ]);
      if (stage === "shutdown") {
        const closing = once(child, "message");
        child.send("close");
        expect((await closing)[0]).toEqual({ closing: true });
      }
      const stopped = once(child, "exit");
      child.kill("SIGKILL");
      await stopped;
      release();
      server.service.before = undefined;
      server.service.after = undefined;
      const reopened = new DuraxisDatabase({ storage: new S3StorageDriver(options), encryption });
      try {
        if (stage !== "initialization") {
          expect((await reopened.getDocument("rows", 1))?.value).toBe(7);
          expect(await reopened.getCommitStatus(baselineId)).toBe("committed");
          expect((await reopened.getDocument("rows", 2))?.value).toBe(
            stage === "head-after" ? 9 : undefined,
          );
          if (encrypted) {
            expect(await reopened.getDocument("rows", 2)).toEqual(
              stage === "head-after" ? { value: 9 } : null,
            );
            const rows = await reopened.queryAll({ collection: "rows", decrypt: ["notes"] });
            expect(rows.map((row) => row.document)).toEqual(
              stage === "head-after"
                ? [{ value: 7 }, { value: 9, notes: "reserved copy" }]
                : [{ value: 7 }],
            );
          }
          if (stage === "head-after")
            expect(await reopened.resolveCommitOutcome(transactionId)).toBe("COMMITTED");
          await reopened.transaction((tx) => tx.insertDocument("rows", { id: 3, value: 11 }));
        } else await reopened.transaction((tx) => tx.put("reopened", new Uint8Array([3])));
        await reopened.verifyIntegrity();
        await reopened.verifyHistory();
      } finally {
        await reopened.close({ closeStorage: true });
      }
    } finally {
      release();
      server.service.before = undefined;
      server.service.after = undefined;
      if (child && child.exitCode === null && child.signalCode === null) {
        const stopped = once(child, "exit");
        child.kill("SIGKILL");
        await stopped;
      }
      await baseline.close({ closeStorage: true });
      await server.close();
    }
  },
  30000,
);
