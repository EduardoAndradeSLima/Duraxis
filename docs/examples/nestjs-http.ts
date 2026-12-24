import "reflect-metadata";
import assert from "node:assert/strict";
import { NestFactory } from "@nestjs/core";
import { withDuraxisBootstrap } from "@duraxis/nestjs";
import { ApplicationModule } from "./nestjs-http-app/app.module.js";
const app = await withDuraxisBootstrap(async () => {
  const app = await NestFactory.create(ApplicationModule, { logger: false, abortOnError: false });
  app.enableShutdownHooks();
  await app.listen(0, "127.0.0.1");
  return app;
});
try {
  const origin = await app.getUrl();
  const send = (method: string, path: string, data?: object) =>
    fetch(origin + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
  assert.equal((await send("POST", "/users", { id: "u1", email: "one@example.com" })).status, 201);
  assert.equal(
    ((await (await send("GET", "/users/u1")).json()) as { email: string }).email,
    "one@example.com",
  );
  assert.equal(
    (await send("PATCH", "/users/u1", { id: "u1", email: "new@example.com" })).status,
    200,
  );
  assert.equal(
    ((await (await send("GET", "/users/u1")).json()) as { email: string }).email,
    "new@example.com",
  );
  assert.equal((await send("DELETE", "/users/u1")).status, 200);
  assert.equal((await send("GET", "/users/u1")).status, 404);
  assert.equal((await send("POST", "/users", { id: "u2", email: "invalid" })).status, 400);
  assert.equal(
    (await send("POST", "/users/rollback-check", { id: "u3", email: "three@example.com" })).status,
    500,
  );
  assert.equal((await send("GET", "/users/u3")).status, 404);
  console.log("NestJS HTTP example passed");
} finally {
  await app.close();
}
