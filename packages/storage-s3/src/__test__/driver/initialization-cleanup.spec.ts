import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { DuraxisDatabase } from "@duraxis/core";
import { createORM, Entity, PrimaryColumn } from "@duraxis/orm";
import { DuraxisModule, getDuraxisDatabaseToken, withDuraxisBootstrap } from "@duraxis/nestjs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { S3StorageDriver } from "../../index.js";
import { FakeS3, testOptions } from "./fake-s3.js";

@Entity("missing")
class Missing {
  @PrimaryColumn({ type: "number" }) id!: number;
}
const drivers: S3StorageDriver[] = [];
function driver() {
  const storage = new S3StorageDriver({
    ...testOptions,
    prefix: "failed-init",
    ownership: "exclusive" as const,
  });
  drivers.push(storage);
  return storage;
}
beforeEach(() => new FakeS3().install());
afterEach(async () => {
  await Promise.all(drivers.splice(0).map((storage) => storage.close()));
  vi.restoreAllMocks();
});

it("reuses configured ORM initialization cleanup and reopens the original S3 namespace", async () => {
  await expect(
    createORM({ driver, entities: [Missing], schema: { mode: "validate" }, closeStorage: true }),
  ).rejects.toThrow();
  const administrator = driver().ownershipRecovery();
  try {
    expect((await administrator.inspect()).state).toBe("released");
  } finally {
    await administrator.close();
  }
  await expect(driver().get("still-empty")).resolves.toBeNull();
});

it("closes S3 after an unrelated Nest provider fails following ownership acquisition", async () => {
  const original = new Error("unrelated provider failed");
  await expect(
    withDuraxisBootstrap(() =>
      Test.createTestingModule({
        imports: [DuraxisModule.forRoot({ driver, entities: [], closeStorage: true })],
        providers: [
          {
            provide: "broken",
            inject: [getDuraxisDatabaseToken()],
            useFactory: async (database: DuraxisDatabase) => {
              await database.getCollectionDefinitions();
              throw original;
            },
          },
        ],
      }).compile(),
    ),
  ).rejects.toBe(original);
  const administrator = driver().ownershipRecovery();
  try {
    expect((await administrator.inspect()).state).toBe("released");
  } finally {
    await administrator.close();
  }
  await expect(driver().get("still-empty")).resolves.toBeNull();
});
