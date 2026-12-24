import { stableHttpAdmission } from "../conformance/stable-http-admission.js";
import { encodeObject } from "../../s3-object.codec.js";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, expect, it } from "vitest";
import { S3StorageDriver } from "../../index.js";

// Exercises the actual SDK middleware/HTTP stack against loopback, never AWS.
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

it("sends real conditional headers, never retries lost mutations, and retries only reads", async () => {
  const entries = new Map<string, { body: Buffer; etag: string; state: string }>();
  let puts = 0;
  let gets = 0;
  let transientReads = 0;
  let dropWriteResponse = false;
  const conditions: (string | undefined)[] = [];
  const admission = stableHttpAdmission();
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (await admission(request, response)) return;
    const key = decodeURIComponent(request.url!.split("?")[0]);
    const current = entries.get(key);
    if (request.method == "PUT") {
      puts++;
      const chunks: Uint8Array[] = [];
      for await (const chunk of request) {
        if (!(chunk instanceof Uint8Array)) throw new Error("Expected HTTP bytes");
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      const etag = `"${createHash("sha256").update(body).digest("hex")}"`;
      const condition = request.headers["if-match"] ?? request.headers["if-none-match"];
      if (Array.isArray(condition)) throw new Error("Unexpected condition list");
      conditions.push(condition);
      entries.set(key, { body, etag, state: String(request.headers["x-amz-meta-duraxis-state"]) });
      if (dropWriteResponse) {
        request.socket.destroy();
        return;
      }
      response.writeHead(200, { ETag: etag });
      response.end();
      return;
    }
    if (!current) {
      response.writeHead(404);
      response.end("<Error><Code>NoSuchKey</Code></Error>");
      return;
    }
    if (request.method == "GET") {
      gets++;
      if (transientReads-- > 0) {
        response.writeHead(503);
        response.end("<Error><Code>SlowDown</Code></Error>");
        return;
      }
    }
    response.writeHead(200, {
      ETag: current.etag,
      "Content-Length": current.body.byteLength,
      "Last-Modified": new Date().toUTCString(),
      "x-amz-meta-duraxis-format": "1",
      "x-amz-meta-duraxis-state": current.state,
      "x-amz-meta-duraxis-header": current.body.subarray(0, 152).toString("base64"),
    });
    response.end(request.method == "HEAD" ? undefined : current.body);
  };
  const server = createServer((request, response) => {
    void handle(request, response).catch(() => response.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address == "string") throw new Error("Expected TCP server");
  const driver = new S3StorageDriver({
    ownership: "shared" as const,
    bucket: "local-test",
    client: {
      region: "us-east-1",
      endpoint: `http://127.0.0.1:${address.port}`,
      forcePathStyle: true,
      maxAttempts: 3,
      credentials: { accessKeyId: "local-test", secretAccessKey: "local-test" },
    },
  });
  cleanups.push(async () => {
    await driver.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const created = await driver.put("key", new Uint8Array([1]), {
    condition: { type: "if-absent" },
  });
  if (!created.success) throw new Error("Expected create");
  expect(conditions).toEqual(["*"]);
  transientReads = 2;
  expect((await driver.get("key"))?.data).toEqual(new Uint8Array([1]));
  expect(gets).toBe(3);
  dropWriteResponse = true;
  await expect(
    driver.put("key", new Uint8Array([2]), {
      condition: { type: "if-version", version: created.version },
    }),
  ).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
  expect(puts).toBe(2);
  expect(conditions).toEqual(["*", created.version]);
  expect((await driver.get("key"))?.data).toEqual(new Uint8Array([2]));
  dropWriteResponse = false;
  await driver.put("dot/../other", new Uint8Array([3]), { condition: { type: "if-absent" } });
  expect(entries.has("/local-test/__duraxis_stable_v1/_/data/dot/../other")).toBe(true);
  expect((await driver.get("dot/../other"))?.data).toEqual(new Uint8Array([3]));
});

it.each(["mutation", "body"] as const)(
  "bounds a stalled S3 %s request and drains its resources",
  async (phase) => {
    let mutations = 0;
    const admission = stableHttpAdmission();
    const server = createServer((request, response) => {
      void (async () => {
        if (await admission(request, response)) return;
        if (request.method === "PUT") {
          mutations++;
          // Consume the request but withhold the mutation's response indefinitely.
          request.resume();
          return;
        }
        response.writeHead(200, {
          ETag: `"${"a".repeat(32)}"`,
          "Content-Length": 1000,
          "Last-Modified": new Date().toUTCString(),
          "x-amz-meta-duraxis-format": "1",
          "x-amz-meta-duraxis-state": "live",
          "x-amz-meta-duraxis-header": Buffer.from(
            encodeObject(
              new Uint8Array(),
              decodeURIComponent(request.url!.split("?")[0]!).slice(1),
              "live",
            ).subarray(0, 152),
          ).toString("base64"),
        });
        response.write(Buffer.alloc(8));
      })().catch(() => response.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP server");
    const driver = new S3StorageDriver({
      ownership: "shared" as const,
      bucket: "deadline-test",
      requestTimeoutMs: 100,
      client: {
        region: "us-east-1",
        endpoint: `http://127.0.0.1:${address.port}`,
        forcePathStyle: true,
        credentials: { accessKeyId: "local-test", secretAccessKey: "local-test" },
        maxAttempts: 3,
      },
    });
    cleanups.push(async () => {
      await driver.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const started = performance.now();
    if (phase === "mutation") {
      await expect(
        driver.put("stalled", new Uint8Array([1]), { condition: { type: "if-absent" } }),
      ).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
      expect(mutations).toBe(1);
    } else await expect(driver.get("stalled")).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(performance.now() - started).toBeLessThan(5000);
    await driver.close();
  },
);
