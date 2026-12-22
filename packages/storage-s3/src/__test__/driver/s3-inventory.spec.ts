import { createHash, randomUUID } from "node:crypto";
import {
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { afterEach, expect, it, vi } from "vitest";
import { DuraxisDatabase } from "@duraxis/core";
import { S3StorageDriver } from "../../index.js";
import { FakeS3, testOptions } from "./fake-s3.js";
afterEach(() => vi.restoreAllMocks());

it("uses LIST-only physical inventory while preserving verified logical listings", async () => {
  const service = new FakeS3();
  service.install();
  const storage = new S3StorageDriver(testOptions);
  const db = new DuraxisDatabase({ storage });
  try {
    await db.transaction((tx) => tx.put("reachable", new Uint8Array([1])));
    for (let i = 0; i < 30; i++) {
      const data = new Uint8Array([i]);
      await storage.put(
        `__duraxis/v1/objects/${randomUUID()}-${createHash("sha256").update(data).digest("hex")}`,
        data,
        { condition: { type: "if-absent" } },
      );
    }
    service.calls.length = 0;
    const logical = await storage.list("__duraxis/v1/objects/");
    expect(logical).toHaveLength(31);
    expect(service.calls.filter((command) => command instanceof HeadObjectCommand)).toHaveLength(
      31,
    );
    service.calls.length = 0;
    const inventory = [];
    for await (const entry of storage.iterateInventory("__duraxis/v1/objects/"))
      inventory.push(entry);
    expect(inventory).toHaveLength(31);
    expect(inventory.every((entry) => entry.logicalState == "unverified")).toBe(true);
    expect(service.calls).toHaveLength(1);
    expect(service.calls[0]).toBeInstanceOf(ListObjectsV2Command);
    service.calls.length = 0;
    const report = await db.collectGarbage(storage, { dryRun: true, olderThanMs: 0 });
    expect(report.physicalInventory).toBe(true);
    expect(report.candidates).toBeGreaterThanOrEqual(30);
    expect(report.deleted).toBe(0);
    expect(service.calls.filter((command) => command instanceof HeadObjectCommand)).toHaveLength(0);
    expect(service.calls.filter((command) => command instanceof PutObjectCommand)).toHaveLength(0);
    expect(service.calls.filter((command) => command instanceof ListObjectsV2Command)).toHaveLength(
      3,
    );
    expect(
      service.calls.filter((command) => command instanceof GetObjectCommand).length,
    ).toBeGreaterThan(0);
  } finally {
    await db.close({ closeStorage: true });
  }
});
