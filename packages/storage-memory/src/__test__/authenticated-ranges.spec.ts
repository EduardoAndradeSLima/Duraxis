import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { MemoryStorageDriver } from "../index.js";

it("copies and independently authenticates bounded ranges and rejects stale versions", async () => {
  const storage = new MemoryStorageDriver();
  const data = new TextEncoder().encode("one-selected-payload-unselected");
  const written = await storage.put("object", data, { condition: { type: "if-absent" } });
  if (!written.success) throw new Error("fixture collision");
  const range = { offset: 4, length: 8 };
  const expectedDigest = createHash("sha256").update(data.subarray(4, 12)).digest("hex");
  const before = storage.getMetrics();
  const result = await storage.getRange("object", range, {
    expectedDigest,
    expectedVersion: written.version,
  });
  expect(result?.data.byteLength).toBe(8);
  expect(result?.data.buffer.byteLength).toBe(8);
  expect(storage.getMetrics().bytesRead - before.bytesRead).toBe(8);
  await expect(
    storage.getRange("object", range, { expectedDigest: "0".repeat(64) }),
  ).rejects.toMatchObject({ code: "CORRUPTION" });
  await expect(
    storage.getRange("object", range, { expectedDigest, expectedVersion: "stale" }),
  ).rejects.toMatchObject({ code: "CORRUPTION" });
  expect((await storage.get("object"))?.data).toEqual(data);
});
