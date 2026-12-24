import { createHash } from "node:crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { S3StorageDriver } from "../../index.js";
import { decodeObject, encodeObject } from "../../s3-object.codec.js";
import { FakeS3, testOptions } from "./fake-s3.js";
let service: FakeS3;
const drivers: S3StorageDriver[] = [];
beforeEach(() => {
  service = new FakeS3();
  service.install();
});
afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close()));
  vi.restoreAllMocks();
});
it.each([
  "isolated/__duraxis/v1/manifest",
  "__duraxis_owned_v1/aXNvbGF0ZWQv/runtime",
  "__duraxis_stable_v1/aXNvbGF0ZWQv/data/orphan",
])(
  "rejects incompatible/unmarked S3 storage at %s without any PUT or deletion",
  async (physical) => {
    const body = Buffer.from("DRXS3v1\0beta-object");
    const entry = {
      body,
      etag: '"beta"',
      metadata: { "duraxis-format": "1" },
      modified: new Date(),
    };
    service.entries.set(`${testOptions.bucket}/${physical}`, entry);
    const driver = new S3StorageDriver({ ...testOptions, ownership: "exclusive" as const });
    drivers.push(driver);
    await expect(
      driver.put("new", new Uint8Array([1]), { condition: { type: "if-absent" } }),
    ).rejects.toMatchObject({ code: "CORRUPTION" });
    expect(service.calls.filter((command) => command instanceof PutObjectCommand)).toHaveLength(0);
    expect([...service.entries.keys()]).toEqual([`${testOptions.bucket}/${physical}`]);
    expect(service.entries.get(`${testOptions.bucket}/${physical}`)?.body).toEqual(body);
  },
);
it("separates stable S3 V1 magic from beta V1 even with valid integrity digests", () => {
  const stable = encodeObject(new Uint8Array([7]), "bucket/key", "live");
  expect(Buffer.from(stable.subarray(0, 8)).toString()).toBe("DXS3S001");
  expect(decodeObject(stable, "bucket/key", "live")).toEqual(new Uint8Array([7]));
  const beta = new Uint8Array(stable);
  beta.set(Buffer.from("DRXS3v1\0"));
  beta.set(createHash("sha256").update(beta.subarray(0, 120)).digest(), 120);
  expect(() => decodeObject(beta, "bucket/key", "live")).toThrow();
});
it("uses stable V1 ownership and rejects beta access through read-only recovery too", async () => {
  const driver = new S3StorageDriver({ ...testOptions, ownership: "exclusive" as const });
  drivers.push(driver);
  await driver.get("empty");
  const [physical, entry] = [...service.entries.entries()].find(([key]) =>
    key.endsWith("/runtime"),
  )!;
  expect(
    JSON.parse(Buffer.from(decodeObject(entry.body, physical, "live")).toString()),
  ).toMatchObject({ identity: "duraxis.stable.s3-owner", format: 1 });
  expect(entry.metadata["duraxis-format"]).toBe("1");
  const beta = new S3StorageDriver({ ...testOptions, prefix: "beta-only", recoveryReadOnly: true });
  drivers.push(beta);
  const puts = service.calls.filter((command) => command instanceof PutObjectCommand).length;
  await expect(beta.get("key")).rejects.toMatchObject({ code: "CORRUPTION" });
  expect(service.calls.filter((command) => command instanceof PutObjectCommand)).toHaveLength(puts);
});
