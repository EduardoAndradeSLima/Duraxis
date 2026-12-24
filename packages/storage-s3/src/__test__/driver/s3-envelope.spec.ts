import { afterEach, expect, it, vi } from "vitest";
import { encodeObject, decodeObject } from "../../s3-object.codec.js";
import { S3StorageDriver } from "../../index.js";
import { FakeS3, testOptions } from "./fake-s3.js";

afterEach(() => vi.restoreAllMocks());

it("covers every envelope byte, including state, version identity and payload length", () => {
  const encoded = encodeObject(new Uint8Array([1, 2, 3]), "bucket/prefix/key", "live");
  for (let i = 0; i < encoded.length; i++) {
    const corrupted = new Uint8Array(encoded);
    corrupted[i] ^= 1;
    expect(() => decodeObject(corrupted, "bucket/prefix/key", "live"), `byte ${i}`).toThrow();
  }
  expect(() => decodeObject(encoded, "bucket/other/key", "live")).toThrow();
  expect(() => decodeObject(encoded, "bucket/prefix/key", "deleted")).toThrow();
  expect(() =>
    decodeObject(encoded.subarray(0, encoded.length - 1), "bucket/prefix/key", "live"),
  ).toThrow();
});

it("rejects metadata state changes in reads, listings and conditional mutations", async () => {
  const service = new FakeS3();
  service.install();
  const driver = new S3StorageDriver(testOptions);
  try {
    const first = await driver.put("key", new Uint8Array([1]), {
      condition: { type: "if-absent" },
    });
    if (!first.success) throw new Error("write failed");
    service.entries.get("duraxis-tests/__duraxis_stable_v1/aXNvbGF0ZWQv/data/key")!.metadata[
      "duraxis-state"
    ] = "deleted";
    await expect(driver.get("key")).rejects.toMatchObject({ code: "CORRUPTION" });
    await expect(driver.list("")).rejects.toMatchObject({ code: "CORRUPTION" });
    await expect(
      driver.put("key", new Uint8Array([2]), { condition: { type: "if-absent" } }),
    ).rejects.toMatchObject({ code: "CORRUPTION" });
    await expect(
      driver.delete("key", { condition: { type: "if-version", version: first.version } }),
    ).rejects.toMatchObject({ code: "CORRUPTION" });
  } finally {
    await driver.close();
  }
});
