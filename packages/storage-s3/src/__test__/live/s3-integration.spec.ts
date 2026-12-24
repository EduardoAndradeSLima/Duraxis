import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { defineStorageConformanceSuite } from "@duraxis/storage-testkit";
import { afterAll, describe, expect, it } from "vitest";
import { S3StorageDriver, type S3StorageDriverOptions } from "../../index.js";
import { defineDatabaseScenarios } from "../conformance/database-scenarios.js";
import { DuraxisDatabase, verifyOfflineRecovery } from "@duraxis/core";

const enabled = process.env.DURAXIS_S3_INTEGRATION == "1";
const bucket = process.env.DURAXIS_S3_TEST_BUCKET;
if (enabled && !bucket)
  throw new Error("DURAXIS_S3_TEST_BUCKET is required for live integration tests");

describe.skipIf(!enabled)("explicitly configured live S3 integration", () => {
  const root = `duraxis-integration/${randomUUID()}/`;
  const options: S3StorageDriverOptions = {
    bucket: bucket ?? "not-configured",
    client: {
      region: process.env.DURAXIS_S3_TEST_REGION ?? "us-east-1",
      ...(process.env.DURAXIS_S3_TEST_ENDPOINT
        ? { endpoint: process.env.DURAXIS_S3_TEST_ENDPOINT }
        : {}),
      forcePathStyle: process.env.DURAXIS_S3_TEST_PATH_STYLE == "1",
    },
  };
  const drivers: S3StorageDriver[] = [];
  const cleanupPrefixes = [root];
  const create = (prefix: string, shared = false) => {
    cleanupPrefixes.push(`__duraxis_stable_v1/${Buffer.from(`${prefix}/`).toString("base64url")}/`);
    const driver = new S3StorageDriver({
      ...options,
      prefix,
      ownership: shared ? "shared" : "exclusive",
    });
    drivers.push(driver);
    return driver;
  };
  defineStorageConformanceSuite({
    name: "live S3",
    createDriver: () => create(`${root}${randomUUID()}`),
  });
  defineDatabaseScenarios(() => {
    const prefix = `${root}${randomUUID()}`;
    return () => create(prefix, true);
  });
  it("enforces stable remote ownership, clean handoff and read-only recovery", async () => {
    const prefix = `${root}${randomUUID()}`;
    const first = create(prefix);
    expect(
      (await first.put("owned", new Uint8Array([7]), { condition: { type: "if-absent" } })).success,
    ).toBe(true);
    const blocked = create(prefix);
    await expect(blocked.get("owned")).rejects.toMatchObject({ code: "OWNERSHIP_CONFLICT" });
    await first.close();
    const next = create(prefix);
    expect((await next.get("owned"))?.data).toEqual(new Uint8Array([7]));
    await expect(
      first.put("stale", new Uint8Array([1]), { condition: { type: "if-absent" } }),
    ).rejects.toMatchObject({ code: "CLOSED" });
    const recovery = new S3StorageDriver({ ...options, prefix, recoveryReadOnly: true });
    drivers.push(recovery);
    await expect(
      recovery.put("forbidden", new Uint8Array([1]), { condition: { type: "if-absent" } }),
    ).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    expect((await recovery.get("owned"))?.data).toEqual(new Uint8Array([7]));
  });
  it("qualifies administrative IfMatch competition without changing existing transaction data", async () => {
    const prefix = `${root}${randomUUID()}`;
    const storage = create(prefix);
    const database = new DuraxisDatabase({ storage });
    let id = "";
    await database.transaction(async (tx) => {
      id = tx.id;
      await tx.put("retained", new Uint8Array([7]));
    });
    await database.close({ closeStorage: true });
    // The original client is closed; use independent, unclaimed administration sources.
    const sources = [create(prefix), create(prefix)];
    const recovery = sources.map((source) => source.ownershipRecovery());
    try {
      const { version } = await recovery[0]!.inspect();
      const results = await Promise.allSettled(
        recovery.map((admin) =>
          admin.recover({
            expectedVersion: version,
            confirmOffline: true,
            validate: verifyOfflineRecovery,
          }),
        ),
      );
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      const reopened = new DuraxisDatabase({ storage: create(prefix) });
      try {
        expect(await reopened.getCommitStatus(id)).toBe("committed");
        await reopened.verifyIntegrity();
      } finally {
        await reopened.close({ closeStorage: true });
      }
    } finally {
      await Promise.all(recovery.map((admin) => admin.close()));
    }
  });
  afterAll(async () => {
    await Promise.all(drivers.map(async (driver) => await driver.close()));
    const client = new S3Client({ ...options.client, maxAttempts: 1 });
    try {
      // Only this run's random namespace is eligible for cleanup. No bucket-wide deletion.
      const objects: { key: string; etag: string }[] = [];
      for (const cleanupPrefix of new Set(cleanupPrefixes)) {
        let token: string | undefined;
        do {
          const page = await client.send(
            new ListObjectsV2Command({
              Bucket: options.bucket,
              Prefix: cleanupPrefix,
              ContinuationToken: token,
            }),
          );
          for (const item of page.Contents ?? []) {
            if (!item.Key?.startsWith(cleanupPrefix) || !item.ETag)
              throw new Error("Unexpected integration cleanup entry");
            objects.push({ key: item.Key, etag: item.ETag });
          }
          token = page.IsTruncated ? page.NextContinuationToken : undefined;
        } while (token);
      }
      for (const object of objects)
        await client.send(
          new DeleteObjectCommand({
            Bucket: options.bucket,
            Key: object.key,
            IfMatch: object.etag,
          }),
        );
    } finally {
      client.destroy();
    }
  }, 120_000);
});
