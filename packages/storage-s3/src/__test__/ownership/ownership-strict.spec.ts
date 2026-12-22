import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";
import { S3StorageDriver } from "../../index.js";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { ownershipHttpServer } from "./ownership-http-server.js";

it("handles administrative rejections without secondary rejections in a strict child process", async () => {
  const server = await ownershipHttpServer();
  const options = {
    bucket: "strict-test",
    ownership: "exclusive" as const,
    prefix: "existing",
    client: {
      region: "us-east-1",
      endpoint: server.endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId: "test", secretAccessKey: "test" },
    },
  };
  const storage = new S3StorageDriver(options);
  await storage.get("empty");
  await storage.close();
  let ambiguous = false;
  server.service.after = (command) => {
    if (ambiguous && command instanceof PutObjectCommand) throw new Error("lost response");
  };
  const script = `
    import assert from 'node:assert/strict';
    import {once} from 'node:events';
    import {S3OwnershipRecovery} from ${JSON.stringify(new URL("../../../dist/index.js", import.meta.url).href)};
    const options=${JSON.stringify(options)};
    const mark=phase=>process.send({phase});
    mark('administrative checks started');
    const missing=new S3OwnershipRecovery({...options,prefix:'missing'});
    await assert.rejects(missing.inspect()); await missing.close(); await missing.close();
    mark('missing ownership check and idempotent close complete');
    const stale=new S3OwnershipRecovery(options);
    await assert.rejects(stale.recover({expectedVersion:'"stale"',confirmOffline:true,validate:async()=>{}})); await stale.close();
    mark('stale version rejection complete');
    const invalid=new S3OwnershipRecovery(options);
    const {version}=await invalid.inspect();
    await assert.rejects(invalid.recover({expectedVersion:version,confirmOffline:true,validate:async()=>{throw new Error('validation');}})); await invalid.close();
    mark('rejected validation complete');
    const pair=[new S3OwnershipRecovery(options),new S3OwnershipRecovery(options)];
    const results=await Promise.allSettled(pair.map(admin=>admin.recover({expectedVersion:version,confirmOffline:true,validate:async()=>{}})));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    await Promise.all(pair.map(admin=>admin.close()));
    mark('concurrent recovery and cleanup complete');
    const unknown=new S3OwnershipRecovery(options); const observed=await unknown.inspect();
    mark('waiting for ambiguous-response IPC handshake');
    const ready=once(process,'message'); process.send('ambiguous'); await ready;
    mark('ambiguous-response IPC handshake complete');
    await assert.rejects(unknown.recover({expectedVersion:observed.version,confirmOffline:true,validate:async()=>{}}),{code:'OUTCOME_UNKNOWN'});
    mark('OUTCOME_UNKNOWN assertion complete');
    await unknown.close(); await new Promise(setImmediate);
    mark('unknown recovery closed; disconnecting IPC'); process.disconnect();
  `;
  const child = spawn(
    process.execPath,
    ["--unhandled-rejections=strict", "--input-type=module", "-e", script],
    { stdio: ["ignore", "ignore", "pipe", "ipc"] },
  );
  let stderr = "";
  let phase = "child spawned";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  child.on("message", (message) => {
    if (
      message &&
      typeof message === "object" &&
      "phase" in message &&
      typeof message.phase === "string"
    ) {
      phase = message.phase;
      return;
    }
    if (message === "ambiguous") {
      ambiguous = true;
      phase = "ambiguous-response IPC handshake received; sending ready";
      child.send("ready");
    }
  });
  try {
    const [code, signal] = await once(child, "close", { signal: AbortSignal.timeout(20000) });
    expect({ code, signal }, `last child phase: ${phase}\nchild stderr:\n${stderr}`).toEqual({
      code: 0,
      signal: null,
    });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "close");
      child.kill("SIGKILL");
      await closed;
    }
    await server.close();
  }
}, 25000);
