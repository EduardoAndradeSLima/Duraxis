import type { OnApplicationShutdown, OnModuleDestroy } from "@nestjs/common";
import { DuraxisDatabase } from "@duraxis/core";
import type { EffectivePhysicalConfiguration } from "@duraxis/core";
import { DuraxisORM } from "@duraxis/orm";
import type { StorageDriver } from "@duraxis/storage";
import type { DuraxisModuleOptions } from "./duraxis.interfaces.js";

function isStorageDriver(value: unknown): value is StorageDriver {
  if (typeof value != "object" || value == null) return false;
  return ["get", "put", "delete", "list"].every(
    (method) => method in value && typeof Reflect.get(value, method) == "function",
  );
}

export class DuraxisNestConnection implements OnModuleDestroy, OnApplicationShutdown {
  #closing?: Promise<void>;
  #beforeClose?: () => Promise<void>;

  private constructor(
    public readonly name: string,
    public readonly database: DuraxisDatabase,
    public readonly orm: DuraxisORM,
    private readonly onClosed: () => void,
  ) {}

  public explainConfiguration(): EffectivePhysicalConfiguration {
    return this.database.explainConfiguration();
  }

  public static async create(
    name: string,
    options: DuraxisModuleOptions,
    onClosed: () => void = () => {},
  ): Promise<DuraxisNestConnection> {
    const driverIsFactory = typeof options.driver == "function";
    const closeStorage = options.closeStorage ?? driverIsFactory;
    let driver: StorageDriver | undefined;
    let database: DuraxisDatabase | undefined;
    let orm: DuraxisORM | undefined;

    try {
      driver = driverIsFactory ? await options.driver() : options.driver;

      if (!isStorageDriver(driver))
        throw new TypeError("Duraxis driver factory returned an invalid StorageDriver");

      database = new DuraxisDatabase({
        ...options.database,
        storage: driver,
      });

      orm = new DuraxisORM({
        database,
        entities: options.entities ?? [],
        ...(options.schema == null ? {} : { schema: options.schema }),
        closeDatabase: true,
        closeStorage,
      });

      await orm.initialize();

      return new DuraxisNestConnection(name, database, orm, onClosed);
    } catch (cause) {
      try {
        if (orm) await orm.close();
        else if (database) await database.close({ closeStorage });
        else if (driver && closeStorage) await driver.close?.();
      } catch (cleanupCause) {
        throw new AggregateError(
          [cause, cleanupCause],
          `Duraxis connection ${name} initialization and cleanup both failed`,
        );
      }

      throw cause;
    }
  }

  public async close(): Promise<void> {
    if (!this.#closing) this.#closing = this.closeResources();
    await this.#closing;
  }

  public setBeforeClose(callback: () => Promise<void>): void {
    if (this.#beforeClose)
      throw new Error(`Duraxis connection ${this.name} already has a close coordinator`);

    this.#beforeClose = callback;
  }

  private async closeResources(): Promise<void> {
    const failures: unknown[] = [];

    try {
      await this.#beforeClose?.();
    } catch (error) {
      failures.push(error);
    }

    try {
      await this.orm.close();
    } catch (error) {
      failures.push(error);
    } finally {
      this.onClosed();
    }

    if (failures.length == 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, `Duraxis connection ${this.name} shutdown failed`);
  }

  public async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  public async onApplicationShutdown(): Promise<void> {
    await this.close();
  }
}
