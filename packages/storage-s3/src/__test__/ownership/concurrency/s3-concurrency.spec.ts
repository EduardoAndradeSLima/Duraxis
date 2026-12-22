import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import {
  CommitOutcomeUnknownError,
  DuraxisDatabase,
  TransactionConflictError,
} from "@duraxis/core";
import { Column, Entity, PrimaryColumn, type Repository } from "@duraxis/orm";
import {
  DuraxisModule,
  InjectDuraxisRepository,
  Transactional,
  getDuraxisRepositoryToken,
} from "@duraxis/nestjs";
import { Injectable, Module } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { S3StorageDriver } from "../../../index.js";
import { FakeS3, testOptions } from "../../driver/fake-s3.js";
import { defineDatabaseScenarios } from "../../conformance/database-scenarios.js";

let service: FakeS3;
const drivers: S3StorageDriver[] = [];
beforeEach(() => {
  service = new FakeS3();
  service.install();
});
afterEach(async () => {
  await Promise.all(drivers.splice(0).map(async (driver) => await driver.close()));
  vi.restoreAllMocks();
});
function create(prefix = "isolated"): S3StorageDriver {
  const driver = new S3StorageDriver({ ...testOptions, prefix });
  drivers.push(driver);
  return driver;
}

describe("S3 driver with the real Duraxis engines and fake S3 transport", () => {
  it.each([
    ["writer", "score"],
    ["migration", "score"],
    ["writer", "id"],
    ["migration", "id"],
  ] as const)(
    "rechecks %s assumptions for %s constraints after publication CAS",
    async (kind, field) => {
      const prefix = randomUUID();
      const first = new DuraxisDatabase({ storage: create(prefix) });
      const second = new DuraxisDatabase({ storage: create(prefix) });
      const schema = {
        name: "cas_schema",
        fields: {
          id: { type: "number" as const, primary: true },
          score: { type: "number" as const },
        },
        indexes: [],
      };
      const target = {
        ...schema,
        fields: {
          ...schema.fields,
          [field]: { ...schema.fields[field], min: field === "id" ? 3 : 0 },
        },
      };
      let release!: () => void, ready!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        ready = resolve;
      });
      try {
        await first.defineCollection(schema);
        let armed = true;
        service.before = async (command) => {
          if (
            armed &&
            command instanceof PutObjectCommand &&
            command.input.Key?.endsWith("/__duraxis/v1/manifest")
          ) {
            armed = false;
            ready();
            await gate;
          }
        };
        const pending = first.transaction((tx) =>
          kind === "writer"
            ? tx.insertDocument("cas_schema", { id: 1, score: -1 }).then(() => {})
            : tx.alterCollection("cas_schema", target),
        );
        const rejected =
          kind === "writer"
            ? expect(pending).rejects.toBeInstanceOf(TransactionConflictError)
            : expect(pending).rejects.toThrow();
        await started;
        await second.transaction((tx) =>
          kind === "writer"
            ? tx.alterCollection("cas_schema", target)
            : tx.insertDocument("cas_schema", { id: 2, score: -1 }).then(() => {}),
        );
        release();
        await rejected;
        expect(first.getMetrics().concurrency.controlCasConflicts).toBeGreaterThan(0);
        const published = (await second.getCollectionDefinitions())[0]!;
        expect((published.fields?.[field] as { min?: number }).min).toBe(
          kind === "writer" ? (field === "id" ? 3 : 0) : undefined,
        );
        expect(await second.getDocument("cas_schema", 1)).toBeNull();
        await second.verifyIntegrity();
      } finally {
        release?.();
        service.before = undefined;
        await Promise.all([first.close(), second.close()]);
      }
    },
  );
  defineDatabaseScenarios(() => {
    const prefix = randomUUID();
    return () => create(prefix);
  });

  it("recovers a lost manifest response through transaction ID and retained history", async () => {
    const driver = create();
    const database = new DuraxisDatabase({ storage: driver });
    let armed = true;
    service.after = (command) => {
      if (
        command instanceof PutObjectCommand &&
        command.input.Key?.endsWith("/__duraxis/v1/manifest") &&
        armed
      ) {
        armed = false;
        throw Object.assign(new Error("response lost"), { code: "ECONNRESET" });
      }
    };
    try {
      let failure: CommitOutcomeUnknownError | undefined;
      try {
        await database.transaction((tx) => tx.put("unknown", new Uint8Array([7])));
      } catch (error) {
        if (!(error instanceof CommitOutcomeUnknownError)) throw error;
        failure = error;
      }
      expect(failure).toBeInstanceOf(CommitOutcomeUnknownError);
      if (!failure) throw new Error("Expected unknown commit outcome");
      expect(failure.cause).toMatchObject({ code: "OUTCOME_UNKNOWN" });
      expect(await database.getCommitStatus(failure.transactionId)).toBe("committed");
      await database.transaction((tx) => tx.put("next", new Uint8Array([8])));
      expect(await database.getCommitStatus(failure.transactionId)).toBe("committed");
      expect(await database.verifyHistory()).toBe(2);
      await database.transaction(async (tx) =>
        expect(await tx.get("unknown")).toEqual(new Uint8Array([7])),
      );
    } finally {
      await database.close({ closeStorage: true });
    }
  });

  it("reconciles a generated write with a lost commit response without reallocating its sequence", async () => {
    const database = new DuraxisDatabase({ storage: create() });
    await database.defineCollection({
      name: "sequence_outcome",
      fields: { id: { type: "number", primary: true, generated: "increment" } },
      indexes: [],
    });
    let armed = true;
    service.after = (command) => {
      if (
        armed &&
        command instanceof PutObjectCommand &&
        command.input.Key?.endsWith("/__duraxis/v1/manifest")
      ) {
        armed = false;
        throw Object.assign(Error("lost generated publication"), { code: "ECONNRESET" });
      }
    };
    try {
      let unknown: CommitOutcomeUnknownError | undefined;
      try {
        await database.transaction((tx) => tx.insertDocument("sequence_outcome", {}));
      } catch (error) {
        if (!(error instanceof CommitOutcomeUnknownError)) throw error;
        unknown = error;
      }
      expect(unknown).toBeInstanceOf(CommitOutcomeUnknownError);
      expect(await database.getCommitStatus(unknown!.transactionId)).toBe("committed");
      expect(await database.getDocument("sequence_outcome", 1)).toEqual({});
      expect(
        (await database.transaction((tx) => tx.insertDocument("sequence_outcome", {}))).id,
      ).toBe(2);
      await database.verifyIntegrity();
    } finally {
      await database.close({ closeStorage: true });
    }
  });

  it("leaves a nonpublished transaction unknown after a connection failure", async () => {
    const driver = create();
    const database = new DuraxisDatabase({ storage: driver });
    service.before = (command) => {
      if (
        command instanceof PutObjectCommand &&
        command.input.Key?.endsWith("/__duraxis/v1/manifest")
      )
        throw Object.assign(new Error("request lost"), { code: "ECONNRESET" });
    };
    try {
      try {
        await database.transaction((tx) => tx.put("absent", new Uint8Array([1])));
        throw new Error("Expected unknown outcome");
      } catch (error) {
        if (!(error instanceof CommitOutcomeUnknownError)) throw error;
        service.before = undefined;
        expect(await database.getCommitStatus(error.transactionId)).toBe("unknown");
        await database.transaction(async (tx) => expect(await tx.get("absent")).toBeNull());
      }
    } finally {
      await database.close({ closeStorage: true });
    }
  });

  it("fails closed for destructive shared-storage GC even with caller exclusivity intent", async () => {
    const driver = create();
    const key = `__duraxis/v1/objects/${randomUUID()}`;
    const first = await driver.put(key, new Uint8Array([1]), { condition: { type: "if-absent" } });
    if (!first.success) throw new Error("Expected write");
    const database = new DuraxisDatabase({ storage: driver });
    try {
      const dryRun = await database.collectGarbage(driver, { dryRun: true, olderThanMs: 0 });
      expect(dryRun.candidates).toBe(1);
      expect(dryRun.deleted).toBe(0);
      // A caller boolean cannot fence independent S3 readers and manifest writers.
      await expect(
        database.collectGarbage(driver, {
          dryRun: false,
          exclusiveMaintenance: true,
          olderThanMs: 0,
        }),
      ).rejects.toThrow("verified single-owner");
      expect((await driver.get(key))?.data).toEqual(new Uint8Array([1]));
    } finally {
      await database.close({ closeStorage: true });
    }
  });
});

@Entity("s3_nest_users")
class User {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) name!: string;
}

@Injectable()
class UserService {
  public constructor(@InjectDuraxisRepository(User) private readonly users: Repository<User>) {}
  @Transactional()
  public async create(id: string, fail = false): Promise<void> {
    await this.users.save({ id, name: id });
    if (fail) throw new Error("rollback");
  }
}

@Module({ imports: [DuraxisModule.forFeature([User])], providers: [UserService] })
class UserModule {}

it("uses the same Nest runtime for the test container and Duraxis integration", () => {
  const consumer = createRequire(import.meta.url);
  const integration = createRequire(consumer.resolve("@duraxis/nestjs"));
  const testing = createRequire(consumer.resolve("@nestjs/testing"));
  for (const name of ["@nestjs/common", "@nestjs/core"]) {
    expect(realpathSync(consumer.resolve(name))).toBe(realpathSync(integration.resolve(name)));
    expect(realpathSync(testing.resolve(name))).toBe(realpathSync(integration.resolve(name)));
  }
});

it.each([true, false])(
  "preserves Nest forRootAsync lifecycle with closeStorage=%s",
  async (closeStorage) => {
    const driver = create();
    const close = vi.spyOn(driver, "close");
    const module = await Test.createTestingModule({
      imports: [
        DuraxisModule.forRootAsync({
          useFactory: async () => ({
            driver,
            closeStorage,
            autoLoadEntities: true,
            schema: { mode: "create" },
          }),
        }),
        UserModule,
      ],
    }).compile();
    try {
      await module.init();
      await module.get(UserService).create("committed");
      await expect(module.get(UserService).create("rolled-back", true)).rejects.toThrow("rollback");
      const users = module.get<Repository<User>>(getDuraxisRepositoryToken(User));
      expect((await users.findById("committed"))?.name).toBe("committed");
      expect(await users.findById("rolled-back")).toBeNull();
    } finally {
      await module.close();
    }
    expect(close).toHaveBeenCalledTimes(closeStorage ? 1 : 0);
  },
);
