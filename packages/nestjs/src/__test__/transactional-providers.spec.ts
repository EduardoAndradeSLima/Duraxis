import { AsyncLocalStorage } from "node:async_hooks";
import { createObserveModule, type createInstanceDecorator } from "@nestjs/observe";
import { TransactionConcurrency } from "@duraxis/core";
import "reflect-metadata";

import {
  Controller,
  Inject,
  Injectable,
  Module,
  Scope,
  SetMetadata,
  forwardRef,
} from "@nestjs/common";
import { ContextIdFactory, NestFactory } from "@nestjs/core";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  Column,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  type Repository,
} from "@duraxis/orm";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { describe, expect, it, vi } from "vitest";
import {
  DuraxisModule,
  InjectDuraxisRepository,
  InjectDuraxisTransactionManager,
  Transactional,
  TransactionalProviderNotReadyError,
  TransactionManager,
  TransactionManagerNotFoundError,
  TransactionManagerShuttingDownError,
  TransactionPropagation,
  TransactionRequiredError,
  UnexpectedTransactionRollbackError,
  getDuraxisRepositoryToken,
  getDuraxisTransactionManagerToken,
} from "../index.js";
import { TransactionManagerRegistry } from "../transactions/transaction-manager.registry.js";
import { DuraxisNestError } from "../duraxis.errors.js";
import { instrumentTransactionalMethods } from "../transactions/transactional.instrumentation.js";

@Entity("automatic_users")
class User {
  @PrimaryColumn({ type: "string" })
  id!: string;

  @Column({ type: "string", required: true })
  name!: string;
}

class BusinessError extends Error {}
const MARKER = Symbol("method metadata");
const SYMBOL_METHOD = Symbol("transactional method");

@Injectable()
class UserService {
  public constructor(
    @InjectDuraxisRepository(User) public readonly repository: Repository<User>,
    @InjectDuraxisTransactionManager() public readonly transactions: TransactionManager,
  ) {}

  @Transactional()
  @SetMetadata(MARKER, "preserved")
  public async create(id: string, fail = false): Promise<User> {
    const user = await this.repository.save({ id, name: id });
    if (fail) throw new Error("after first write");
    return user;
  }

  @Transactional()
  public async [SYMBOL_METHOD](): Promise<boolean> {
    return this.transactions.currentStatus()?.active ?? false;
  }

  @Transactional({ noRollbackFor: [BusinessError] })
  public async unrelatedError(id: string): Promise<void> {
    await this.repository.save({ id, name: id });
    throw new Error("unrelated error");
  }

  @Transactional({ noRollbackFor: [BusinessError] })
  public async explicitRollbackOnly(id: string): Promise<void> {
    await this.repository.save({ id, name: id });
    this.transactions.setRollbackOnly();
    throw new BusinessError("excluded error after rollback-only");
  }

  @Transactional()
  public async catchesExcluded(id: string): Promise<void> {
    try {
      await this.excluded(id);
    } catch (error) {
      if (!(error instanceof BusinessError)) throw error;
    }
  }

  @Transactional({ noRollbackFor: [BusinessError] })
  public async excluded(id: string): Promise<void> {
    await this.repository.save({ id, name: id });
    throw new BusinessError("excluded");
  }

  @Transactional()
  public async catchesLocally(id: string): Promise<void> {
    await this.repository.save({ id, name: id });
    try {
      throw new BusinessError("caught inside the same boundary");
    } catch (error) {
      if (!(error instanceof BusinessError)) throw error;
    }
  }

  @Transactional()
  public async raises(error: Error): Promise<void> {
    throw error;
  }

  @Transactional()
  public async propagates(error: Error): Promise<void> {
    await this.raises(error);
  }
}

@Injectable()
class CallerService {
  public constructor(@Inject(UserService) public readonly users: UserService) {}

  public async create(id: string): Promise<User> {
    return await this.users.create(id);
  }
}

@Controller()
class UserController {
  public constructor(@Inject(UserService) public readonly users: UserService) {}

  public async create(id: string): Promise<User> {
    return await this.users.create(id);
  }
}

// Regression: the feature module has exactly the ordinary consumer configuration.
@Module({
  imports: [DuraxisModule.forFeature([User])],
  controllers: [UserController],
  providers: [UserService],
})
class UserModule {}

function root() {
  return DuraxisModule.forRoot({
    driver: new MemoryStorageDriver(),
    autoLoadEntities: true,
    schema: { mode: "create" },
  });
}

async function compile(): Promise<TestingModule> {
  return await Test.createTestingModule({
    imports: [root(), UserModule],
  }).compile();
}

describe("ordinary Nest transactional providers", () => {
  it("preserves identity, constructor injection, arguments, results and method metadata", async () => {
    const module = await compile();
    try {
      const service = module.get(UserService);
      expect(service).toBeInstanceOf(UserService);
      expect(module.get(UserController).users).toBe(service);
      expect(service.repository).toBe(module.get(getDuraxisRepositoryToken(User)));
      expect(await module.get(UserController).create("consumer")).toMatchObject({
        id: "consumer",
        name: "consumer",
      });
      expect(await service.repository.findById("consumer")).toMatchObject({ id: "consumer" });
      expect(await service[SYMBOL_METHOD]()).toBe(true);
      expect(Reflect.getMetadata(MARKER, service.create)).toBe("preserved");
    } finally {
      await module.close();
    }
  });

  it("instruments the same service instance injected into another provider", async () => {
    const module = await Test.createTestingModule({
      imports: [root(), DuraxisModule.forFeature([User])],
      providers: [UserService, CallerService],
    }).compile();
    try {
      const caller = module.get(CallerService);
      expect(caller.users).toBe(module.get(UserService));
      expect(await caller.create("service-call")).toMatchObject({ id: "service-call" });
    } finally {
      await module.close();
    }
  });

  it("propagates the original exception through participating REQUIRED boundaries", async () => {
    const module = await compile();
    try {
      const error = new BusinessError("original error");
      await expect(module.get(UserService).propagates(error)).rejects.toBe(error);
    } finally {
      await module.close();
    }
  });

  it("rolls back the first write when the ordinary provider throws", async () => {
    const module = await compile();
    try {
      const service = module.get(UserController).users;
      await expect(service.create("rollback", true)).rejects.toThrow("after first write");
      expect(await service.repository.findById("rollback")).toBeNull();
    } finally {
      await module.close();
    }
  });

  it("does not let an unrelated noRollbackFor rule commit a failure", async () => {
    const module = await compile();
    try {
      const service = module.get(UserService);
      await expect(service.unrelatedError("unrelated")).rejects.toThrow("unrelated error");
      expect(await service.repository.findById("unrelated")).toBeNull();
    } finally {
      await module.close();
    }
  });

  it("honors rollback-only even when the escaping exception is excluded", async () => {
    const module = await compile();
    try {
      const service = module.get(UserService);
      await expect(service.explicitRollbackOnly("rollback-only")).rejects.toBeInstanceOf(
        UnexpectedTransactionRollbackError,
      );
      expect(await service.repository.findById("rollback-only")).toBeNull();
    } finally {
      await module.close();
    }
  });

  it("commits caught local exceptions and caught excluded participating exceptions", async () => {
    const module = await compile();
    try {
      const service = module.get(UserService);
      await service.catchesExcluded("caught-excluded");
      await service.catchesLocally("caught-local");
      expect(await service.repository.findById("caught-excluded")).not.toBeNull();
      expect(await service.repository.findById("caught-local")).not.toBeNull();
    } finally {
      await module.close();
    }
  });

  it("keeps instrumentation idempotent across repeated initialization", async () => {
    const module = await compile();
    try {
      const service = module.get(UserService);
      const method = service.create;
      instrumentTransactionalMethods(service);
      instrumentTransactionalMethods(service);
      await module.init();
      await module.init();
      expect(service.create).toBe(method);
      const execute = vi.spyOn(service.transactions, "execute");
      await service.create("once");
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      await module.close();
    }
  });

  it("isolates managers even for nested calls across independent applications", async () => {
    const first = await compile();
    const second = await compile();
    try {
      const firstService = first.get(UserService);
      const secondService = second.get(UserService);
      await expect(
        firstService.transactions.execute({}, "outer application", async () => {
          await firstService.create("same-id");
          await secondService.create("same-id");
          expect(secondService.transactions.currentStatus()).toBeNull();
          throw new Error("first application rollback");
        }),
      ).rejects.toThrow("first application rollback");
      expect(await firstService.repository.findById("same-id")).toBeNull();
      expect(await secondService.repository.findById("same-id")).not.toBeNull();
      await first.close();
      await secondService.create("first-app-closed");
    } finally {
      await first.close();
      await second.close();
    }
  });

  it.each([Scope.DEFAULT, Scope.TRANSIENT, Scope.REQUEST])(
    "intercepts Nest-managed instances in scope %s",
    async (scope) => {
      let constructions = 0;
      @Injectable({ scope })
      class ScopedService extends UserService {
        public constructor(
          @InjectDuraxisRepository(User) repository: Repository<User>,
          @InjectDuraxisTransactionManager() transactions: TransactionManager,
        ) {
          super(repository, transactions);
          constructions++;
        }
      }
      const module = await Test.createTestingModule({
        imports: [root(), DuraxisModule.forFeature([User])],
        providers: [ScopedService],
      }).compile();
      try {
        const first = await module.resolve(ScopedService, ContextIdFactory.create());
        const second = await module.resolve(ScopedService, ContextIdFactory.create());
        expect(first === second).toBe(scope == Scope.DEFAULT);
        expect(constructions).toBe(scope == Scope.DEFAULT ? 1 : 2);
        await first.create("first-scope");
        await expect(second.create("second-scope", true)).rejects.toThrow("after first write");
        expect(await first.repository.findById("first-scope")).not.toBeNull();
        expect(await first.repository.findById("second-scope")).toBeNull();
      } finally {
        await module.close();
      }
    },
  );

  it("inherits class metadata for new methods, overrides and instance functions", async () => {
    @Transactional({ readOnly: true })
    @Injectable()
    class Base {
      public constructor(
        @InjectDuraxisTransactionManager() public readonly transactions: TransactionManager,
      ) {}

      public async status(): Promise<boolean> {
        return false;
      }
    }
    @Injectable()
    class Derived extends Base {
      public override async status(): Promise<boolean> {
        return this.transactions.currentStatus()?.readOnly ?? false;
      }

      public extra = async (): Promise<boolean> =>
        this.transactions.currentStatus()?.readOnly ?? false;

      @Transactional({ readOnly: false, propagation: TransactionPropagation.NEVER })
      public async overrideOptions(): Promise<boolean> {
        return this.transactions.currentStatus() == null;
      }
    }
    const module = await Test.createTestingModule({
      imports: [root()],
      providers: [Derived],
    }).compile();
    try {
      const service = module.get(Derived);
      expect(await service.status()).toBe(true);
      expect(await service.extra()).toBe(true);
      expect(await service.overrideOptions()).toBe(true);
    } finally {
      await module.close();
    }
  });

  it("supports transactional calls in startup hooks and rejects calls after shutdown", async () => {
    @Transactional()
    @Injectable()
    class StartupService {
      public constructor(@Inject(UserService) private readonly users: UserService) {}

      public async onModuleInit(): Promise<void> {
        expect(this.users.transactions.currentStatus()).toBeNull();
        await this.users.create("module-init");
      }

      @Transactional()
      public async onApplicationBootstrap(): Promise<void> {
        expect(this.users.transactions.currentStatus()?.active).toBe(true);
        await this.users.create("application-bootstrap");
      }
    }
    const module = await Test.createTestingModule({
      imports: [root(), DuraxisModule.forFeature([User])],
      providers: [StartupService, UserService],
    }).compile();
    try {
      await module.init();
      const service = module.get(UserService);
      expect(await service.repository.findById("module-init")).not.toBeNull();
      expect(await service.repository.findById("application-bootstrap")).not.toBeNull();
      await module.close();
      expect(() => service.create("closed")).toThrow(TransactionManagerNotFoundError);
      await expect(
        service.transactions.execute({}, "closed", async () => {}),
      ).rejects.toBeInstanceOf(TransactionManagerShuttingDownError);
    } finally {
      await module.close();
    }
  });

  it("selects a connection per invocation and rejects unknown connections", async () => {
    @Transactional({ connectionName: "first" })
    @Injectable()
    class MultipleConnections {
      public constructor(
        @InjectDuraxisRepository(User, "first") public readonly first: Repository<User>,
        @InjectDuraxisRepository(User, "second") public readonly second: Repository<User>,
        @InjectDuraxisTransactionManager("first") public readonly firstManager: TransactionManager,
        @InjectDuraxisTransactionManager("second")
        public readonly secondManager: TransactionManager,
      ) {}

      public async firstBoundary(): Promise<void> {
        await this.first.save({ id: "first", name: "first" });
        await this.secondBoundary();
        expect(this.secondManager.currentStatus()).toBeNull();
        expect(this.firstManager.currentStatus()?.connectionName).toBe("first");
        throw new Error("first connection rollback");
      }

      @Transactional({ connectionName: "second" })
      public async secondBoundary(): Promise<void> {
        expect(this.firstManager.currentStatus()?.connectionName).toBe("first");
        expect(this.secondManager.currentStatus()?.connectionName).toBe("second");
        await this.second.save({ id: "second", name: "second" });
        expect(await this.second.createQueryBuilder().count("*", "total").getRawOne()).toEqual({
          total: 1,
        });
        expect(await this.first.createQueryBuilder().count("*", "total").getRawOne()).toEqual({
          total: 1,
        });
      }

      @Transactional({ connectionName: "unknown" })
      public async unknown(): Promise<void> {
        throw new Error("must never execute");
      }
    }
    const module = await Test.createTestingModule({
      imports: [
        ...["first", "second"].map((name) =>
          DuraxisModule.forRoot({
            name,
            driver: new MemoryStorageDriver(),
            autoLoadEntities: true,
            schema: { mode: "create" },
          }),
        ),
        DuraxisModule.forFeature([User], "first"),
        DuraxisModule.forFeature([User], "second"),
      ],
      providers: [MultipleConnections],
    }).compile();
    try {
      const service = module.get(MultipleConnections);
      await expect(service.firstBoundary()).rejects.toThrow("first connection rollback");
      expect(await service.first.findById("first")).toBeNull();
      expect(await service.second.findById("second")).not.toBeNull();
      expect(service.firstManager.currentStatus()).toBeNull();
      expect(service.secondManager.currentStatus()).toBeNull();
      expect(() => service.unknown()).toThrow(TransactionManagerNotFoundError);
    } finally {
      await module.close();
    }
  });

  it("supports providers whose request scope is inherited from a dependency", async () => {
    @Injectable({ scope: Scope.REQUEST })
    class RequestDependency {}

    @Injectable()
    class RequestConsumer {
      public constructor(
        @Inject(RequestDependency) public readonly dependency: RequestDependency,
        @InjectDuraxisTransactionManager() private readonly transactions: TransactionManager,
      ) {}

      @Transactional()
      public async active(): Promise<boolean> {
        return this.transactions.currentStatus()?.active ?? false;
      }
    }
    const module = await Test.createTestingModule({
      imports: [root()],
      providers: [RequestConsumer, RequestDependency],
    }).compile();
    try {
      const context = ContextIdFactory.create();
      const first = await module.resolve(RequestConsumer, context);
      expect(await module.resolve(RequestConsumer, context)).toBe(first);
      const second = await module.resolve(RequestConsumer, ContextIdFactory.create());
      expect(first.dependency).not.toBe(second.dependency);
      expect(await first.active()).toBe(true);
      expect(await second.active()).toBe(true);
    } finally {
      await module.close();
    }
  });

  it("rejects transactional calls from a constructor before property injection", async () => {
    @Injectable()
    class EarlyService {
      public constructor() {
        void this.invoke();
      }

      @Transactional()
      public async invoke(): Promise<void> {
        throw new Error("must never execute");
      }
    }
    await expect(
      Test.createTestingModule({ imports: [root()], providers: [EarlyService] }).compile(),
    ).rejects.toBeInstanceOf(TransactionalProviderNotReadyError);
  });

  it.each(["value", "factory"])(
    "rejects %s instances without Nest property injection",
    async (kind) => {
      @Injectable()
      class UnmanagedService {
        @Transactional()
        public async invoke(): Promise<void> {
          throw new Error("must never execute");
        }
      }
      const instance = new UnmanagedService();
      expect(() => instance.invoke()).toThrow(TransactionalProviderNotReadyError);
      const provider =
        kind == "value"
          ? { provide: UnmanagedService, useValue: instance }
          : { provide: UnmanagedService, useFactory: () => instance };
      const module = await Test.createTestingModule({
        imports: [root()],
        providers: [provider],
      }).compile();
      try {
        expect(() => module.get(UnmanagedService).invoke()).toThrow(
          TransactionalProviderNotReadyError,
        );
      } finally {
        await module.close();
      }
    },
  );
});

@Entity("nest_generated")
class Generated {
  @PrimaryGeneratedColumn("increment") id!: number;
  @Column({ type: "string", required: true }) name!: string;
  @CreateDateColumn() created!: Date;
  @UpdateDateColumn() updated!: Date;
}
@Injectable()
class GeneratedService {
  constructor(@InjectDuraxisRepository(Generated) readonly repository: Repository<Generated>) {}
  @Transactional()
  async create(fail = false): Promise<Generated> {
    const first = await this.repository.save({ name: "first" });
    const second = await this.repository.save({ name: "second" });
    expect(second.id).toBe(first.id + 1);
    if (fail) throw Error("rollback generated");
    return (await this.repository.update(first.id, { name: "updated" }, { returning: "entities" }))
      .entities![0]!;
  }
}
it("shares generated identifiers, partial writes and rollback through injected transactional repositories", async () => {
  const module = await Test.createTestingModule({
    imports: [
      DuraxisModule.forRoot({
        driver: new MemoryStorageDriver(),
        entities: [Generated],
        schema: { mode: "create" },
      }),
      DuraxisModule.forFeature([Generated]),
    ],
    providers: [GeneratedService],
  }).compile();
  await module.init();
  try {
    const service = module.get(GeneratedService);
    await expect(service.create(true)).rejects.toThrow("rollback generated");
    const created = await service.create();
    expect(created.id).toBe(1);
    expect(created.name).toBe("updated");
    expect(created.created).toBeInstanceOf(Date);
    expect(created.updated).toBeInstanceOf(Date);
    expect((await service.repository.find()).map((row) => row.id)).toEqual([1, 2]);
  } finally {
    await module.close();
  }
});

@Injectable()
class PessimisticUserService {
  constructor(@InjectDuraxisRepository(User) readonly users: Repository<User>) {}
  @Transactional({ concurrency: TransactionConcurrency.PESSIMISTIC_WRITE })
  async rename(id: string): Promise<User> {
    const before = await this.users.findById(id);
    if (!before) throw new Error("User missing");
    return (
      await this.users.update(id, { name: before.name + " protected" }, { returning: "entities" })
    ).entities![0]!;
  }
  @Transactional({ concurrency: TransactionConcurrency.PESSIMISTIC_WRITE })
  async nestedRename(id: string): Promise<User> {
    const before = await this.users.findById(id);
    if (!before) throw new Error("User missing");
    try {
      await this.requiresNew(id);
      throw new Error("Expected ancestor rejection");
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("ancestor")) throw error;
    }
    return (
      await this.users.update(id, { name: before.name + " nested" }, { returning: "entities" })
    ).entities![0]!;
  }
  @Transactional({
    concurrency: TransactionConcurrency.PESSIMISTIC_WRITE,
    propagation: TransactionPropagation.REQUIRES_NEW,
  })
  async requiresNew(id: string): Promise<User | null> {
    return this.users.findById(id);
  }
}
it("routes injected repositories through lazy pessimistic Core transactions", async () => {
  const module = await Test.createTestingModule({
    imports: [root(), DuraxisModule.forFeature([User])],
    providers: [PessimisticUserService],
  }).compile();
  await module.init();
  try {
    const service = module.get(PessimisticUserService);
    await service.users.insert({ id: "pessimistic", name: "original" });
    expect((await service.rename("pessimistic")).name).toBe("original protected");
    expect((await service.users.findById("pessimistic"))?.name).toBe("original protected");
    expect((await service.nestedRename("pessimistic")).name).toBe("original protected nested");
  } finally {
    await module.close();
  }
});

it.each([
  TransactionPropagation.SUPPORTS,
  TransactionPropagation.NOT_SUPPORTED,
  TransactionPropagation.NEVER,
])("rejects pessimistic concurrency without a physical transaction (%s)", async (propagation) => {
  const module = await compile();
  await module.init();
  try {
    const manager = module.get<TransactionManager>(getDuraxisTransactionManagerToken());
    let called = false;
    await expect(
      manager.execute(
        { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE, propagation },
        "nontransactional",
        async () => {
          called = true;
          return 1;
        },
      ),
    ).rejects.toBeInstanceOf(TransactionRequiredError);
    expect(called).toBe(false);
  } finally {
    await module.close();
  }
});

// Exercise Nest's existing property injection setter without exposing internal symbols.
function injectRegistry(instance: object, managers: unknown): void {
  for (
    let prototype = Object.getPrototypeOf(instance);
    prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    const token = Object.getOwnPropertySymbols(prototype).find(
      (symbol) => symbol.description === "Duraxis transaction managers",
    );
    if (token) {
      Object.getOwnPropertyDescriptor(prototype, token)!.set!.call(instance, managers);
      return;
    }
  }
  throw new Error("Missing Nest injection setter");
}

function bindingSymbol(instance: object): symbol | undefined {
  return Object.getOwnPropertySymbols(instance).find(
    (symbol) => symbol.description === "Duraxis transaction managers binding",
  );
}

describe("instance-owned transaction manager bindings", () => {
  it.each([false, true])(
    "binds through a proxy: %s, and accepts every transparent receiver",
    async (bindProxy) => {
      const module = await compile();
      try {
        const managed = module.get(UserService);
        const instance = new UserService(managed.repository, managed.transactions);
        const proxy = new Proxy(instance, {});
        const nested = new Proxy(new Proxy(proxy, {}), {});
        const registry = module.get(TransactionManagerRegistry);
        injectRegistry(bindProxy ? nested : instance, registry);
        const execute = vi.spyOn(managed.transactions, "execute");
        for (const [index, receiver] of [instance, proxy, nested].entries()) {
          await receiver.create(`proxy-${index}`);
          expect(await receiver[SYMBOL_METHOD]()).toBe(true);
        }
        expect(execute).toHaveBeenCalledTimes(6);
        expect(Reflect.getMetadata(MARKER, nested.create)).toBe("preserved");
        const descriptor = Object.getOwnPropertyDescriptor(proxy, bindingSymbol(instance)!);
        expect(descriptor).toEqual({
          value: registry,
          enumerable: false,
          configurable: false,
          writable: false,
        });
        expect(Reflect.set(proxy, bindingSymbol(instance)!, new TransactionManagerRegistry())).toBe(
          false,
        );
        expect(Reflect.deleteProperty(nested, bindingSymbol(instance)!)).toBe(false);
        expect(Object.keys(instance)).not.toContain(bindingSymbol(instance));
        const method = instance.create;
        injectRegistry(proxy, registry);
        expect(instance.create).toBe(method);
        expect(() => injectRegistry(nested, new TransactionManagerRegistry())).toThrow(
          /different transaction managers registry/,
        );
        expect(instance.create).toBe(method);
        for (const invalid of [undefined, null, {}, { get() {} }])
          expect(() => injectRegistry(instance, invalid)).toThrow(DuraxisNestError);
        const inherited = Object.create(instance) as UserService;
        expect(() => inherited.create("inherited")).toThrow(TransactionalProviderNotReadyError);
        expect(await managed.repository.findById("inherited")).toBeNull();
        await module.close();
        expect(() => nested.create("proxy-closed")).toThrow(TransactionManagerNotFoundError);
      } finally {
        await module.close();
      }
    },
  );

  it("rejects invalid initial and existing bindings before changing provider methods", async () => {
    const module = await compile();
    try {
      const managed = module.get(UserService);
      const registry = module.get(TransactionManagerRegistry);
      for (const invalid of [undefined, null, {}, { get() {} }]) {
        const instance = new UserService(managed.repository, managed.transactions);
        const method = instance.create;
        expect(() => injectRegistry(instance, invalid)).toThrow(DuraxisNestError);
        expect(bindingSymbol(instance)).toBeUndefined();
        expect(instance.create).toBe(method);
        expect(() => instance.create("invalid-registry")).toThrow(
          TransactionalProviderNotReadyError,
        );
      }
      const instance = new UserService(managed.repository, managed.transactions);
      const getter = vi.fn(() => registry);
      Object.defineProperty(instance, bindingSymbol(managed)!, { get: getter });
      expect(() => injectRegistry(instance, registry)).toThrow(
        /Invalid Duraxis transaction managers binding/,
      );
      expect(() => instance.create("invalid-binding")).toThrow(DuraxisNestError);
      expect(getter).not.toHaveBeenCalled();
      expect(await managed.repository.findById("invalid-binding")).toBeNull();
    } finally {
      await module.close();
    }
  });

  it("does not publish readiness when instrumentation fails, and permits retry", async () => {
    @Transactional()
    class InstanceService {
      public invoke = async () => "ready";
    }
    const module = await compile();
    try {
      const instance = new InstanceService();
      const method = instance.invoke;
      Object.defineProperty(instance, "invoke", {
        value: method,
        configurable: true,
        writable: false,
      });
      const proxy = new Proxy(instance, {
        defineProperty(target, property, descriptor) {
          if (property === "invoke") throw new Error("instrumentation failed");
          return Reflect.defineProperty(target, property, descriptor);
        },
      });
      const registry = module.get(TransactionManagerRegistry);
      expect(() => injectRegistry(proxy, registry)).toThrow("instrumentation failed");
      expect(bindingSymbol(instance)).toBeUndefined();
      injectRegistry(instance, registry);
      expect(await instance.invoke()).toBe("ready");
    } finally {
      await module.close();
    }
  });

  it("preserves the invocation receiver and rejects conflicting injection before modifying methods", async () => {
    const module = await compile();
    try {
      @Transactional()
      class Receiver {
        async self(): Promise<this> {
          return this;
        }
      }
      const instance = new Receiver();
      const proxy = new Proxy(instance, {});
      injectRegistry(instance, module.get(TransactionManagerRegistry));
      expect(await proxy.self()).toBe(proxy);
      const external = async () => "external";
      Object.defineProperty(instance, "extra", { value: external, configurable: true });
      expect(() => injectRegistry(proxy, new TransactionManagerRegistry())).toThrow(
        DuraxisNestError,
      );
      expect(instance).toHaveProperty("extra", external);
    } finally {
      await module.close();
    }
  });

  it("recognizes metadata-preserving external wrappers for REQUIRES_NEW", async () => {
    @Injectable()
    class Service extends UserService {
      @Transactional({ propagation: TransactionPropagation.REQUIRES_NEW })
      async independent(id: string): Promise<User> {
        return this.create(id);
      }
    }
    const module = await Test.createTestingModule({
      imports: [root(), DuraxisModule.forFeature([User])],
      providers: [Service],
    }).compile();
    try {
      const service = module.get(Service);
      const original = service.independent;
      const external = function (this: Service, ...args: [string]) {
        return Reflect.apply(original, this, args);
      };
      for (const key of Reflect.getOwnMetadataKeys(original))
        Reflect.defineMetadata(key, Reflect.getOwnMetadata(key, original), external);
      service.independent = external;
      instrumentTransactionalMethods(service);
      expect(service.independent).toBe(external);
      const execute = vi.spyOn(service.transactions, "execute");
      await expect(
        service.transactions.execute({}, "outer", async () => {
          await new Proxy(service, {}).independent("independent");
          throw new Error("outer rollback");
        }),
      ).rejects.toThrow("outer rollback");
      expect(execute).toHaveBeenCalledTimes(3); // outer, REQUIRES_NEW, inner REQUIRED
      expect(await service.repository.findById("independent")).not.toBeNull();
    } finally {
      await module.close();
    }
  });

  it("supports forwardRef circular providers", async () => {
    @Injectable()
    class First extends UserService {
      @Inject(forwardRef(() => Second)) public second!: Pick<Second, "first" | "create">;
    }
    @Injectable()
    class Second {
      constructor(@Inject(forwardRef(() => First)) readonly first: First) {}
      @Transactional()
      async create(): Promise<User> {
        return this.first.create("circular");
      }
    }
    const module = await Test.createTestingModule({
      imports: [root(), DuraxisModule.forFeature([User])],
      providers: [First, Second],
    }).compile();
    try {
      const first = module.get(First);
      expect(first.second.first).toBe(first);
      expect(await first.second.create()).toMatchObject({ id: "circular" });
    } finally {
      await module.close();
    }
  });

  it.each(
    [false, true].flatMap((active) =>
      [Scope.DEFAULT, Scope.REQUEST, Scope.TRANSIENT].map((scope) => ({ active, scope })),
    ),
  )(
    "integrates with actual Observe instrumentation (active trace: $active, scope: $scope)",
    async ({ active, scope }) => {
      @Transactional()
      @Injectable({ scope })
      class ObservedService extends UserService {
        @Transactional({ propagation: TransactionPropagation.REQUIRES_NEW })
        async independent(id: string): Promise<User> {
          return this.create(id);
        }
        async classBoundary(): Promise<boolean> {
          return this.transactions.currentStatus()?.active ?? false;
        }
      }
      const { ObserveModule, ObserveInstrument } = createObserveModule({
        sourceContext: false,
        attachTraceIdToLogs: false,
        skipInstrumentation: (instance) => !(instance instanceof UserService),
      });
      // Disable collection and network workers; open a real registry trace below to test the active path.
      const observe = ObserveModule.forRoot({
        serviceId: "duraxis-test",
        enabled: false,
        outgoing: false,
      });
      @Module({
        imports: [observe, root(), DuraxisModule.forFeature([User])],
        providers: [ObservedService],
      })
      class ObservedModule {}
      const module = await NestFactory.createApplicationContext(ObservedModule, {
        instrument: ObserveInstrument,
        logger: false,
      });
      try {
        await module.init();
        const registryToken = (
          Reflect.getMetadata("providers", ObserveModule) as import("@nestjs/common").Provider[]
        ).find(
          (provider) =>
            typeof provider === "object" &&
            "provide" in provider &&
            typeof provider.provide === "function" &&
            provider.provide.name === "OperationTraceRegistry",
        );
        if (!registryToken || typeof registryToken !== "object" || !("provide" in registryToken))
          throw new Error("Observe registry provider missing");
        const traces = module.get<Parameters<typeof createInstanceDecorator>[1]>(
          registryToken.provide,
        );
        const als = module.get<AsyncLocalStorage<Map<string, unknown>>>(AsyncLocalStorage);
        const start = vi.spyOn(traces, "internalStartTraceStep");
        const service = await module.resolve(ObservedService, ContextIdFactory.create());
        const invoke = async () => {
          const execute = vi.spyOn(service.transactions, "execute");
          await service.create("observed");
          await expect(service.create("observed-rollback", true)).rejects.toThrow(
            "after first write",
          );
          expect(await service.repository.findById("observed")).not.toBeNull();
          expect(await service.repository.findById("observed-rollback")).toBeNull();
          await expect(
            service.transactions.execute({}, "observed outer", async () => {
              await service.independent("observed-independent");
              throw new Error("observed outer rollback");
            }),
          ).rejects.toThrow("observed outer rollback");
          expect(await service.repository.findById("observed-independent")).not.toBeNull();
          expect(await service.classBoundary()).toBe(true);
          expect(execute).toHaveBeenCalledTimes(6);
        };
        if (active) {
          traces.startTrace("duraxis-test", { protocol: "test", operationId: "transaction" });
          await als.run(new Map([["traceId", "duraxis-test"]]), invoke);
          traces.endTrace("duraxis-test");
          expect((await traces.pluckSnapshot("duraxis-test"))?.traces.length).toBeGreaterThan(0);
          expect(start).toHaveBeenCalled();
        } else {
          await invoke();
          expect(start).not.toHaveBeenCalled();
        }
      } finally {
        await module.close();
      }
    },
  );
});

it("isolates concurrent transaction contexts across proxy receivers", async () => {
  @Injectable()
  class ConcurrentService extends UserService {
    @Transactional()
    async held(
      id: string,
      entered: () => void,
      release: Promise<void>,
      fail: boolean,
    ): Promise<void> {
      await this.repository.save({ id, name: id });
      entered();
      await release;
      expect(this.transactions.currentStatus()?.active).toBe(true);
      if (fail) throw new BusinessError("concurrent rollback");
    }
  }
  const module = await Test.createTestingModule({
    imports: [root(), DuraxisModule.forFeature([User])],
    providers: [ConcurrentService],
  }).compile();
  try {
    const service = module.get(ConcurrentService);
    let release!: () => void;
    let entered!: () => void;
    let arrivals = 0;
    const ready = new Promise<void>((resolve) => {
      entered = () => {
        if (++arrivals === 2) resolve();
      };
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const results = Promise.allSettled([
      new Proxy(service, {}).held("concurrent-commit", entered, gate, false),
      new Proxy(new Proxy(service, {}), {}).held("concurrent-rollback", entered, gate, true),
    ]);
    await ready;
    expect(service.transactions.currentStatus()).toBeNull();
    release();
    expect((await results).map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(await service.repository.findById("concurrent-commit")).not.toBeNull();
    expect(await service.repository.findById("concurrent-rollback")).toBeNull();
  } finally {
    await module.close();
  }
});

it("replays native aggregate builders and keeps raw iteration bound to the transaction", async () => {
  @Injectable()
  class AggregateService {
    constructor(@InjectDuraxisRepository(User) readonly users: Repository<User>) {}
    @Transactional()
    async totals(fail = false) {
      await this.users.save({ id: "aggregate", name: "group" });
      const query = this.users
        .createQueryBuilder("u")
        .select({ name: "u.name" })
        .count("*", "total")
        .groupBy(["u.name"])
        .having("total", "gte", 1)
        .orderBy("total", "DESC");
      const rows = [];
      for await (const row of query.streamRaw()) rows.push(row);
      expect(await query.getRawOne()).toEqual({ name: "group", total: 1 });
      if (fail) throw new Error("aggregate rollback");
      return rows;
    }
    @Transactional({ readOnly: true })
    async escaped() {
      return this.users.createQueryBuilder().count("*", "total").streamRaw();
    }
  }
  const module = await Test.createTestingModule({
    imports: [root(), DuraxisModule.forFeature([User])],
    providers: [AggregateService],
  }).compile();
  try {
    const service = module.get(AggregateService);
    await expect(service.totals(true)).rejects.toThrow("aggregate rollback");
    expect(await service.users.count()).toBe(0);
    expect(await service.totals()).toEqual([{ name: "group", total: 1 }]);
    const createdOutside = service.users.createQueryBuilder().count("*", "total").streamRaw();
    const preparedIterator = createdOutside[Symbol.asyncIterator]();
    const manager = module.get<TransactionManager>(getDuraxisTransactionManagerToken());
    expect(
      await manager.execute({ readOnly: true }, "read-only native aggregate", async () =>
        service.users.createQueryBuilder().count("*", "total").getRawOne(),
      ),
    ).toEqual({ total: 1 });
    await expect(
      manager.execute({}, "consume prepared stream", async () => {
        await service.users.save({ id: "pending-stream", name: "group" });
        expect(await preparedIterator.next()).toMatchObject({ done: false, value: { total: 2 } });
        await preparedIterator.return?.();
        throw new Error("stream rollback");
      }),
    ).rejects.toThrow("stream rollback");
    const startedOutside = service.users
      .createQueryBuilder()
      .count("*", "total")
      .streamRaw()
      [Symbol.asyncIterator]();
    expect(await startedOutside.next()).toMatchObject({ done: false, value: { total: 1 } });
    await expect(
      manager.execute({}, "reject iterator context switch", async () => startedOutside.next()),
    ).rejects.toThrow(/context.*active|context.*closed/i);
    const escaped = await service.escaped();
    await expect(
      (async () => {
        for await (const _ of escaped) {
        }
      })(),
    ).rejects.toThrow(/context.*active|context.*closed/i);
  } finally {
    await module.close();
  }
});
