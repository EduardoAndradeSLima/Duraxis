import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AsyncDiskStorageDriver } from "../../index.js";
it("uses bounded positioned Disk reads with physical metadata and selected-byte verification", async () => {
  const directory = await mkdtemp(join(tmpdir(), "duraxis-ranges-"));
  const storage = await AsyncDiskStorageDriver.open({ directory });
  try {
    const data = new TextEncoder().encode("selected" + "x".repeat(1000000));
    const written = await storage.put("record", data, { condition: { type: "if-absent" } });
    if (!written.success) throw new Error("fixture collision");
    const expectedDigest = createHash("sha256").update(data.subarray(0, 8)).digest("hex");
    const before = storage.getMetrics().bytesRead;
    expect(
      (
        await storage.getRange(
          "record",
          { offset: 0, length: 8 },
          { expectedDigest, expectedVersion: written.version },
        )
      )?.data,
    ).toEqual(data.slice(0, 8));
    expect(storage.getMetrics().bytesRead - before).toBeLessThan(2048);
    await expect(
      storage.getRange("record", { offset: 0, length: 8 }, { expectedDigest: "0".repeat(64) }),
    ).rejects.toMatchObject({ code: "CORRUPTION" });
    expect((await storage.get("record"))?.data).toEqual(data);
  } finally {
    await storage.close();
    await rm(directory, { recursive: true, force: true });
  }
});
