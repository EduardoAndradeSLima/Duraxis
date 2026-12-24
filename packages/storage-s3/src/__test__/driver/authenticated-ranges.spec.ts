import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { Readable } from "node:stream";
import { S3StorageDriver } from "../../index.js";
import { FakeS3, testOptions, serviceError } from "./fake-s3.js";
afterEach(() => vi.restoreAllMocks());
it.each(["complete", "range"])(
  "accounts for consumed bytes and GET attempts across a retried %s read",
  async (mode) => {
    const fixture = new FakeS3();
    fixture.install();
    const storage = new S3StorageDriver({
      ...testOptions,
      client: { ...testOptions.client, maxAttempts: 2 },
    });
    try {
      await storage.put("record", Buffer.from("selected-other"), {
        condition: { type: "if-absent" },
      });
      let failed = false;
      fixture.mutateResponse = (command, response) => {
        if (
          failed ||
          !(command instanceof GetObjectCommand) ||
          !command.input.Key?.includes("/data/")
        )
          return;
        failed = true;
        Object.assign(response, {
          Body: Readable.from(
            (async function* () {
              yield Buffer.from("sel");
              throw serviceError("InternalError", 500);
            })(),
          ),
        });
      };
      const result =
        mode === "range"
          ? await storage.getRange(
              "record",
              { offset: 0, length: 8 },
              { expectedDigest: createHash("sha256").update("selected").digest("hex") },
            )
          : await storage.get("record");
      expect(result?.physicalRequests).toBe(2);
      expect(result?.physicalBytesRead).toBe(mode === "range" ? 11 : 169);
    } finally {
      await storage.close();
    }
  },
);
it("performs one native authenticated S3 Range GET and validates version and digest", async () => {
  const fixture = new FakeS3();
  fixture.install();
  const storage = new S3StorageDriver(testOptions);
  try {
    const data = new TextEncoder().encode("prefix-selected-" + "x".repeat(100000));
    const written = await storage.put("record", data, { condition: { type: "if-absent" } });
    if (!written.success) throw new Error("fixture collision");
    const expectedDigest = createHash("sha256").update(data.subarray(7, 15)).digest("hex");
    const before = fixture.calls.length;
    expect(
      (
        await storage.getRange(
          "record",
          { offset: 7, length: 8 },
          { expectedDigest, expectedVersion: written.version },
        )
      )?.data,
    ).toEqual(data.slice(7, 15));
    const gets = fixture.calls.slice(before).filter((c) => c instanceof GetObjectCommand);
    expect(gets).toHaveLength(1);
    expect(gets[0]?.input.Range).toBe("bytes=159-166");
    await expect(
      storage.getRange("record", { offset: 7, length: 8 }, { expectedDigest: "0".repeat(64) }),
    ).rejects.toMatchObject({ code: "CORRUPTION" });
    await expect(
      storage.getRange(
        "record",
        { offset: 7, length: 8 },
        { expectedDigest, expectedVersion: '"stale"' },
      ),
    ).rejects.toMatchObject({ code: "CORRUPTION" });
  } finally {
    await storage.close();
  }
});

it.each(["status", "range", "truncated", "oversized"])(
  "rejects %s native range responses",
  async (fault) => {
    const fixture = new FakeS3();
    fixture.install();
    const storage = new S3StorageDriver(testOptions);
    try {
      await storage.put("record", Buffer.from("selected-other"), {
        condition: { type: "if-absent" },
      });
      fixture.mutateResponse = (command, response) => {
        if (!(command instanceof GetObjectCommand) || !command.input.Range) return;
        if (fault === "status") Object.assign(response, { $metadata: { httpStatusCode: 200 } });
        else if (fault === "range") Object.assign(response, { ContentRange: "bytes 153-160/166" });
        else
          Object.assign(response, {
            Body: Readable.from([
              Buffer.from(fault === "truncated" ? "select" : "selected-too-long"),
            ]),
          });
      };
      await expect(
        storage.getRange(
          "record",
          { offset: 0, length: 8 },
          { expectedDigest: createHash("sha256").update("selected").digest("hex") },
        ),
      ).rejects.toMatchObject({ code: "CORRUPTION" });
    } finally {
      await storage.close();
    }
  },
);
