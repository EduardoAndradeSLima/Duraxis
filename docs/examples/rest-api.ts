import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createDatabase, defineDuraxisConfig } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const database = await createDatabase(
  defineDuraxisConfig({ driver: () => new MemoryStorageDriver() }),
);

const server = createServer((request, response) => {
  const handle = async () => {
    if (request.method === "POST" && request.url === "/users") {
      let body = "";
      for await (const part of request) {
        body += String(part);
        if (Buffer.byteLength(body) > 16384) {
          response.writeHead(413).end();
          return;
        }
      }
      let input: unknown;
      try {
        input = JSON.parse(body);
      } catch {
        response.writeHead(400).end();
        return;
      }
      if (
        !input ||
        typeof input !== "object" ||
        !("id" in input) ||
        !("email" in input) ||
        typeof input.id !== "string" ||
        typeof input.email !== "string"
      ) {
        response.writeHead(400).end();
        return;
      }
      const record = { id: input.id, email: input.email };
      await database.transaction((tx) => tx.insertDocument("users", record));
      response.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify(record));
    } else if (request.method === "GET" && request.url?.startsWith("/users/")) {
      const user = await database.getDocument("users", decodeURIComponent(request.url.slice(7)));
      response
        .writeHead(user ? 200 : 404, { "content-type": "application/json" })
        .end(JSON.stringify(user));
    } else response.writeHead(404).end();
  };
  void handle().catch(() => {
    response.writeHead(500).end();
  });
});
try {
  await database.defineCollection({
    name: "users",
    fields: { id: { type: "string", primary: true }, email: { type: "string", required: true } },
    indexes: [],
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing server address");
  const origin = `http://127.0.0.1:${address.port}`;
  const created = await fetch(`${origin}/users`, {
    method: "POST",
    body: JSON.stringify({ id: "user-1", email: "user@example.com" }),
  });
  assert.equal(created.status, 201);
  assert.equal((await fetch(`${origin}/users/user-1`)).status, 200);
  console.log("REST API example passed");
} finally {
  if (server.listening)
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  await database.close();
}
