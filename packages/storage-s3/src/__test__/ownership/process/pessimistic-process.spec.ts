import { stableHttpAdmission } from "../../conformance/stable-http-admission.js";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { DuraxisDatabase, RecordLockManager, TransactionConcurrency } from "@duraxis/core";
import { S3StorageDriver } from "../../../index.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function setup(shared = true) {
  const entries = new Map<string, { body: Buffer; etag: string; state: string }>();
  const admission = stableHttpAdmission();
  const server = createServer((request, response) => {
    void (async () => {
      if (await admission(request, response)) return;
      const key = decodeURIComponent(request.url!.split("?")[0]!);
      if (request.method === "PUT") {
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of request) {
          bytes += chunk.length;
          if (bytes > 16 * 1024 * 1024) throw new Error("Test request too large");
          chunks.push(Buffer.from(chunk));
        }
        // Test CAS is checked after reading the body, immediately before the synchronous mutation.
        const current = entries.get(key);
        if (
          (request.headers["if-none-match"] === "*" && current) ||
          (request.headers["if-match"] !== undefined &&
            request.headers["if-match"] !== current?.etag)
        ) {
          response.writeHead(412);
          response.end("<Error><Code>PreconditionFailed</Code></Error>");
          return;
        }
        if (!request.headers["if-match"] && request.headers["if-none-match"] !== "*")
          throw new Error("Missing conditional write");
        const body = Buffer.concat(chunks),
          etag = `"${createHash("sha256").update(body).digest("hex")}"`;
        entries.set(key, {
          body,
          etag,
          state: String(request.headers["x-amz-meta-duraxis-state"]),
        });
        response.writeHead(200, { ETag: etag });
        response.end();
        return;
      }
      const current = entries.get(key);
      if (!current) {
        response.writeHead(404);
        response.end("<Error><Code>NoSuchKey</Code></Error>");
        return;
      }
      response.writeHead(200, {
        ETag: current.etag,
        "Content-Length": current.body.length,
        "Last-Modified": new Date().toUTCString(),
        "x-amz-meta-duraxis-format": "1",
        "x-amz-meta-duraxis-state": current.state,
        "x-amz-meta-duraxis-header": current.body.subarray(0, 152).toString("base64"),
      });
      response.end(request.method === "HEAD" ? undefined : current.body);
    })().catch(() => response.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP server");
  const options = {
    ownership: shared ? ("shared" as const) : ("exclusive" as const),
    bucket: "process-test",
    client: {
      region: "us-east-1",
      endpoint: `http://127.0.0.1:${address.port}`,
      forcePathStyle: true,
      credentials: { accessKeyId: "local-test", secretAccessKey: "local-test" },
    },
  };
  const storage = new S3StorageDriver(options),
    database = new DuraxisDatabase({ storage });
  cleanups.push(async () => {
    await database.close({ closeStorage: true });
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await database.defineCollection({
    name: "accounts",
    fields: { id: { type: "number", primary: true }, balance: { type: "number" } },
    indexes: [],
  });
  await database.transaction(async (tx) => {
    await tx.insertDocument("accounts", { id: 1, balance: 10 });
    await tx.insertDocument("accounts", { id: 2, balance: 20 });
  });
  function worker(
    id: number,
    nativeMutation = false,
  ): {
    child: ChildProcess;
    locked: Promise<{ stage: string; transactionId: string; balance: number }>;
    done: Promise<{ stage: string; error?: string; calls: number }>;
  } {
    const script = `
      import { DuraxisDatabase, TransactionConcurrency } from ${JSON.stringify(new URL("../../../../../core/dist/index.js", import.meta.url).href)};
      import { S3StorageDriver } from ${JSON.stringify(new URL("../../../../dist/index.js", import.meta.url).href)};
      const database = new DuraxisDatabase({ storage: new S3StorageDriver(${JSON.stringify(options)}) });
      let calls = 0;
      try {
        await database.transaction(async tx => {
          calls++;
          const row = await tx.getDocument("accounts", ${id});
          ${nativeMutation ? `await tx.updateByIds("accounts", [${id}], { balance: row.balance + 1 });` : `await tx.updateDocument("accounts", ${id}, { balance: row.balance + 1 });`}
          process.send({ stage: "locked", transactionId: tx.id, balance: row.balance });
          await new Promise(resolve => process.once("message", resolve));
        }, { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, timeout: 5000 });
        process.send({ stage: "done", calls });
      } catch (error) { process.send({ stage: "error", error: error.message, calls }); }
      finally { await database.close({ closeStorage: true }); process.disconnect(); }
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let stderr = "";
    child.stderr!.on("data", (bytes) => {
      stderr = (stderr + bytes.toString()).slice(-4096);
    });
    const wait = <T>(stage: string): Promise<T> =>
      new Promise((resolve, reject) => {
        const message = (value: { stage: string }) => {
          if (value.stage === stage || value.stage === "error") {
            cleanup();
            resolve(value as T);
          }
        };
        const exit = () => {
          cleanup();
          reject(new Error(`Worker exited before ${stage}: ${stderr}`));
        };
        const cleanup = () => {
          child.removeListener("message", message);
          child.removeListener("exit", exit);
        };
        child.on("message", message);
        child.on("exit", exit);
      });
    const locked = wait<{ stage: string; transactionId: string; balance: number }>("locked"),
      done = wait<{ stage: string; error?: string; calls: number }>("done");
    void locked.catch(() => {});
    void done.catch(() => {});
    cleanups.push(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        if (process.platform !== "win32") child.kill("SIGCONT");
        child.kill("SIGKILL");
        await once(child, "exit");
      }
    });
    return { child, locked, done };
  }
  return { database, storage, worker, options };
}

it("publishes native indexed mutations from independent processes over SDK HTTP", async () => {
  const { database, worker } = await setup();
  const first = worker(1, true),
    second = worker(2, true);
  const exited = [once(first.child, "exit"), once(second.child, "exit")];
  expect((await first.locked).stage).toBe("locked");
  expect((await second.locked).stage).toBe("locked");
  first.child.send("commit");
  second.child.send("commit");
  expect(await first.done).toEqual({ stage: "done", calls: 1 });
  expect(await second.done).toEqual({ stage: "done", calls: 1 });
  await Promise.all(exited);
  expect((await database.getDocument("accounts", 1))?.balance).toBe(11);
  expect((await database.getDocument("accounts", 2))?.balance).toBe(21);
});

it("commits independent pessimistic records from separate processes over the real S3 HTTP stack", async () => {
  const { database, worker } = await setup();
  const first = worker(1),
    second = worker(2);
  expect((await first.locked).stage).toBe("locked");
  expect((await second.locked).stage).toBe("locked");
  first.child.send("commit");
  second.child.send("commit");
  expect(await first.done).toEqual({ stage: "done", calls: 1 });
  expect(await second.done).toEqual({ stage: "done", calls: 1 });
  expect((await database.getDocument("accounts", 1))!.balance).toBe(11);
  expect((await database.getDocument("accounts", 2))!.balance).toBe(21);
});

it.skipIf(process.platform === "win32")(
  "fences a suspended process after explicit expiry recovery, without replaying its callback",
  async () => {
    const { database, storage, worker } = await setup();
    const suspended = worker(1),
      granted = await suspended.locked;
    expect(granted.stage).toBe("locked");
    suspended.child.kill("SIGSTOP");
    const manager = new RecordLockManager(storage),
      { head } = await manager.load(),
      lease = await manager.tables.lease(head.leaseRoot, granted.transactionId);
    const clock = vi.spyOn(Date, "now").mockReturnValue(lease!.expiresAt + 1);
    try {
      await database.transaction((tx) => tx.getDocument("accounts", 1), {
        concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
        recoveryClockSkewMs: 0,
      });
    } finally {
      clock.mockRestore();
    }
    suspended.child.kill("SIGCONT");
    suspended.child.send("commit");
    expect(await suspended.done).toMatchObject({
      stage: "error",
      error: "Transaction lease lost",
      calls: 1,
    });
    expect((await database.getDocument("accounts", 1))!.balance).toBe(10);
    manager.dispose();
  },
);

it("recovers an abandoned process only through explicit lease revocation and a higher fence", async () => {
  const { database: previous, options, worker } = await setup();
  const abandoned = worker(1),
    granted = await abandoned.locked;
  expect(granted.stage).toBe("locked");
  abandoned.child.kill("SIGKILL");
  await once(abandoned.child, "exit");
  await previous.close({ closeStorage: true });
  const storage = new S3StorageDriver(options),
    database = new DuraxisDatabase({ storage });
  cleanups.push(() => database.close({ closeStorage: true }));
  const manager = new RecordLockManager(storage),
    { head } = await manager.load(),
    lease = await manager.tables.lease(head.leaseRoot, granted.transactionId);
  await expect(
    database.transaction((tx) => tx.getDocument("accounts", 1), {
      concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
      onLocked: "nowait",
    }),
  ).rejects.toThrow("unavailable");
  const clock = vi.spyOn(Date, "now").mockReturnValue(lease!.expiresAt + 1);
  try {
    await database.transaction(
      async (tx) => {
        const row = await tx.getDocument("accounts", 1);
        expect(row!.balance).toBe(10);
        await tx.updateDocument("accounts", 1, { balance: 12 });
      },
      { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, recoveryClockSkewMs: 0 },
    );
    const current = await manager.load();
    expect(BigInt(current.head.fencingSequence)).toBeGreaterThan(BigInt(head.fencingSequence));
    expect(await manager.tables.lease(current.head.leaseRoot, granted.transactionId)).toMatchObject(
      { state: "revoked", outcome: "aborted", lockCount: 0 },
    );
  } finally {
    clock.mockRestore();
    manager.dispose();
  }
  expect((await database.getDocument("accounts", 1))!.balance).toBe(12);
});

it("retains acknowledged outcomes and denies takeover after a real stable-owner process crash", async () => {
  const { database, options } = await setup(false);
  await database.close({ closeStorage: true });
  const script = `
    import { DuraxisDatabase } from ${JSON.stringify(new URL("../../../../../core/dist/index.js", import.meta.url).href)};
    import { S3StorageDriver } from ${JSON.stringify(new URL("../../../../dist/index.js", import.meta.url).href)};
    const db = new DuraxisDatabase({ storage: new S3StorageDriver(${JSON.stringify(options)}) });
    let id;
    await db.transaction(async tx => { id = tx.id; await tx.updateDocument("accounts", 1, { balance: 77 }); });
    process.send({ id });
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  });
  const [{ id }] = (await once(child, "message")) as [{ id: string }];
  const contender = new S3StorageDriver(options);
  cleanups.push(() => contender.close());
  await expect(contender.get("key")).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
  const next = new S3StorageDriver(options);
  cleanups.push(() => next.close());
  await expect(next.get("key")).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
  const recovery = new S3StorageDriver({ ...options, recoveryReadOnly: true });
  const restored = new DuraxisDatabase({ storage: recovery });
  cleanups.push(() => restored.close({ closeStorage: true }));
  expect(await restored.getCommitStatus(id)).toBe("committed");
  expect((await restored.getDocument("accounts", 1))?.balance).toBe(77);
  await restored.verifyIntegrity();
});
