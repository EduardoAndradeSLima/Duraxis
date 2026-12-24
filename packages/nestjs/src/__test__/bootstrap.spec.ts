import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { createServer } from "node:net";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { expect, it, vi } from "vitest";
import { DuraxisModule, getDuraxisDatabaseToken, withDuraxisBootstrap } from "../index.js";
import { DuraxisConnectionRegistry } from "../duraxis.registry.js";
import type { DuraxisDatabase } from "@duraxis/core";
import { JSONCodec } from "@duraxis/core/codecs";

it("captures explicit APSE configuration through Nest and releases resources at shutdown", async () => {
  const storage = new MemoryStorageDriver();
  const module = await Test.createTestingModule({
    imports: [
      DuraxisModule.forRoot({
        driver: () => storage,
        entities: [],
        database: { physicalStorage: { strategy: "adaptive" } },
      }),
    ],
  }).compile();
  const database = module.get<DuraxisDatabase>(getDuraxisDatabaseToken());
  try {
    expect(database.explainConfiguration()).toMatchObject({
      engine: "apse",
      codec: { id: "binary-v1", builtIn: true },
      policies: { maintenance: "manual" },
      maturity: { status: "stable", automaticMaintenanceStatus: "experimental" },
    });
    await database.defineCollection({
      name: "items",
      fields: { id: { type: "number", primary: true }, value: { type: "string" } },
      indexes: [],
    });
    await database.transaction((tx) => tx.insertDocument("items", { id: 1, value: "binary" }));
    expect(await database.getDocument("items", 1)).toEqual({ value: "binary" });
    await database.verifyIntegrity();
  } finally {
    await module.close();
  }
  expect(database.getMetrics().resources.current.workingBytes ?? 0).toBe(0);
});

it("forwards built-in identifiers and codec constructors through sync and async Nest configuration", async () => {
  class NestCodec extends JSONCodec {
    public override readonly id: string = "nestjs-custom-json-v1";
  }
  const modules = [
    await Test.createTestingModule({
      imports: [
        DuraxisModule.forRoot({
          driver: () => new MemoryStorageDriver(),
          entities: [],
          database: { physicalCodec: "segmented" },
        }),
      ],
    }).compile(),
    await Test.createTestingModule({
      imports: [
        DuraxisModule.forRootAsync({
          useFactory: () => ({
            driver: () => new MemoryStorageDriver(),
            entities: [],
            database: { physicalCodec: NestCodec },
          }),
        }),
      ],
    }).compile(),
  ];
  try {
    for (const [index, module] of modules.entries()) {
      const database = module.get<DuraxisDatabase>(getDuraxisDatabaseToken()),
        name = `nest_codec_${index}`;
      await database.defineCollection({
        name,
        fields: { id: { type: "number", primary: true } },
        indexes: [],
      });
      await database.transaction((tx) => tx.insertDocument(name, { id: 1 }));
      expect(await database.getDocument(name, 1)).toEqual({});
    }
  } finally {
    await Promise.all(modules.map((module) => module.close()));
  }
});

it("closes a created connection when an unrelated provider prevents Nest bootstrap", async () => {
  const storage = Object.assign(new MemoryStorageDriver(), { close: async () => {} });
  const close = vi.fn(async () => {});
  storage.close = close;
  const original = new Error("unrelated provider failed");
  await expect(
    withDuraxisBootstrap(() =>
      Test.createTestingModule({
        imports: [DuraxisModule.forRoot({ driver: () => storage, entities: [] })],
        providers: [
          {
            provide: "broken",
            inject: [getDuraxisDatabaseToken()],
            useFactory: () => {
              throw original;
            },
          },
        ],
      }).compile(),
    ),
  ).rejects.toBe(original);
  expect(close).toHaveBeenCalledTimes(1);
});

it("drains partial initialization and closes connections even if another provider fails first", async () => {
  const storage = Object.assign(new MemoryStorageDriver(), { close: async () => {} });
  const close = vi.fn(async () => {});
  storage.close = close;
  const registry = new DuraxisConnectionRegistry();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = new Error("bootstrap failed");
  let pending!: Promise<unknown>;
  const result = withDuraxisBootstrap(async () => {
    pending = registry.create("partial", {
      driver: async () => {
        await gate;
        return storage;
      },
      entities: [],
    });
    void pending.catch(() => undefined);
    throw original;
  });
  release();
  await expect(result).rejects.toBe(original);
  await expect(pending).rejects.toThrow("bootstrap already failed");
  expect(close).toHaveBeenCalledTimes(1);
});

it("preserves the original bootstrap error together with a storage cleanup failure", async () => {
  const storage = Object.assign(new MemoryStorageDriver(), { close: async () => {} });
  const cleanup = new Error("cleanup failed");
  storage.close = async () => {
    throw cleanup;
  };
  const original = new Error("listen failed");
  try {
    await withDuraxisBootstrap(async () => {
      await new DuraxisConnectionRegistry().create("default", {
        driver: () => storage,
        entities: [],
      });
      throw original;
    });
    expect.unreachable();
  } catch (cause) {
    expect(cause).toBeInstanceOf(AggregateError);
    expect((cause as AggregateError).errors).toEqual([original, cleanup]);
  }
});

it("allows repeated shutdown and a watch-style fresh application using the same storage", async () => {
  const storage = Object.assign(new MemoryStorageDriver(), { close: async () => {} });
  const close = vi.fn(async () => {});
  storage.close = close;
  for (let iteration = 0; iteration < 2; iteration++) {
    const module = await withDuraxisBootstrap(() =>
      Test.createTestingModule({
        imports: [DuraxisModule.forRoot({ driver: storage, closeStorage: true, entities: [] })],
      }).compile(),
    );
    await module.init();
    await module.close();
    await module.close();
  }
  expect(close).toHaveBeenCalledTimes(2);
});

it("closes ready providers without waiting for slower concurrent initialization", async () => {
  let release!: () => void, closed!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const readyClosed = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const fast = Object.assign(new MemoryStorageDriver(), {
    close: vi.fn(async () => {
      closed();
    }),
  });
  const slow = Object.assign(new MemoryStorageDriver(), { close: vi.fn(async () => {}) });
  const original = new Error("bootstrap failed");
  let late!: Promise<unknown>;
  const failed = withDuraxisBootstrap(async () => {
    const registry = new DuraxisConnectionRegistry();
    await registry.create("ready", { driver: () => fast, entities: [] });
    late = registry.create("slow", {
      driver: async () => {
        await gate;
        return slow;
      },
      entities: [],
    });
    void late.catch(() => {});
    throw original;
  });
  const rejected = expect(failed).rejects.toBe(original);
  await readyClosed;
  expect(slow.close).not.toHaveBeenCalled();
  release();
  await rejected;
  await expect(late).rejects.toThrow("bootstrap already failed");
  expect(fast.close).toHaveBeenCalledTimes(1);
  expect(slow.close).toHaveBeenCalledTimes(1);
});

it("isolates concurrent bootstrap scopes and observes unawaited initialization failures", async () => {
  const good = Object.assign(new MemoryStorageDriver(), { close: vi.fn(async () => {}) });
  const bad = Object.assign(new MemoryStorageDriver(), { close: vi.fn(async () => {}) });
  const original = new Error("another bootstrap failed");
  const successful = withDuraxisBootstrap(async () =>
    new DuraxisConnectionRegistry().create("same-name", { driver: () => good, entities: [] }),
  );
  const failed = withDuraxisBootstrap(async () => {
    await new DuraxisConnectionRegistry().create("same-name", { driver: () => bad, entities: [] });
    throw original;
  });
  await expect(failed).rejects.toBe(original);
  const connection = await successful;
  expect(good.close).not.toHaveBeenCalled();
  expect(bad.close).toHaveBeenCalledTimes(1);
  await connection.close();
  await connection.close();
  expect(good.close).toHaveBeenCalledTimes(1);
  const failedCreation = new Error("unawaited factory failed");
  await expect(
    withDuraxisBootstrap(async () => {
      void new DuraxisConnectionRegistry()
        .create("unawaited", {
          driver: async () => {
            throw failedCreation;
          },
          entities: [],
        })
        .catch(() => {});
    }),
  ).rejects.toBe(failedCreation);
});

it("cleans up connections created later in an already failed asynchronous scope", async () => {
  const storage = Object.assign(new MemoryStorageDriver(), { close: vi.fn(async () => {}) });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let later!: Promise<unknown>;
  const original = new Error("failed before connection provider was scheduled");
  await expect(
    withDuraxisBootstrap(async () => {
      later = (async () => {
        await gate;
        return new DuraxisConnectionRegistry().create("late", {
          driver: () => storage,
          entities: [],
        });
      })();
      void later.catch(() => {});
      throw original;
    }),
  ).rejects.toBe(original);
  release();
  await expect(later).rejects.toThrow("bootstrap already failed");
  expect(storage.close).toHaveBeenCalledTimes(1);
});

it.each(["create", "init", "listen"])(
  "closes owned storage on real NestFactory %s failure",
  async (phase) => {
    const storage = Object.assign(new MemoryStorageDriver(), { close: vi.fn(async () => {}) });
    const original = new Error(`failure during ${phase}`);
    const occupied = createServer();
    await new Promise<void>((resolve) => occupied.listen(0, "127.0.0.1", resolve));
    const address = occupied.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP address");
    class App {}
    Module({
      imports: [DuraxisModule.forRoot({ driver: () => storage, entities: [] })],
      providers:
        phase === "create"
          ? [
              {
                provide: "broken",
                inject: [getDuraxisDatabaseToken()],
                useFactory: () => {
                  throw original;
                },
              },
            ]
          : [
              {
                provide: "hook",
                useValue: {
                  onModuleInit() {
                    if (phase === "init") throw original;
                  },
                },
              },
            ],
    })(App);
    let app: INestApplication | undefined;
    try {
      const result = withDuraxisBootstrap(async () => {
        app = await NestFactory.create(App, { abortOnError: false, logger: false });
        if (phase === "init") await app.init();
        if (phase === "listen") await app.listen(address.port, "127.0.0.1");
      });
      if (phase === "listen") await expect(result).rejects.toMatchObject({ code: "EADDRINUSE" });
      else await expect(result).rejects.toBe(original);
      expect(storage.close).toHaveBeenCalledTimes(1);
    } finally {
      await app?.close().catch(() => {});
      await new Promise<void>((resolve, reject) =>
        occupied.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);
