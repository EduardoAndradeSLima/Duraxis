<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/nestjs API reference

Generated from public exports at the documentation baseline. Application entry points are marked separately from engine/extension types. Signatures retain options and return types; follow linked adoption and lifecycle guidance before using low-level exports. Receive Transaction from a database callback rather than constructing it manually; QueryContext, planners, mappers and ownership internals are extension surfaces. Native getters are shown as accessors and static factories remain static.

## DEFAULT_DURAXIS_CONNECTION

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/duraxis.tokens.ts).

```ts
const DEFAULT_DURAXIS_CONNECTION: "default";
```

## DuplicateDuraxisConnectionError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/duraxis.errors.ts).

```ts
class DuplicateDuraxisConnectionError extends DuraxisNestError {
  constructor(connectionName: string);
}
```

## DuraxisDriverFactory

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/duraxis.interfaces.ts).

```ts
export type DuraxisDriverFactory = () => StorageDriver | Promise<StorageDriver>;
```

## DuraxisModule

Application API. [Declaration](../../packages/nestjs/src/duraxis.module.ts).

```ts
class DuraxisModule {
  static forRoot(options: DuraxisRootModuleOptions | DuraxisConfiguration): DynamicModule;
  static forRootAsync<TArguments extends readonly unknown[]>(
    options: DuraxisModuleAsyncOptions<TArguments>,
  ): DynamicModule;
  static forFeature(entities: readonly EntityClass[], connectionName?: string): DynamicModule;
}
```

## DuraxisModuleAsyncOptions

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/duraxis.interfaces.ts).

```ts
export interface DuraxisModuleAsyncOptions<
  TArguments extends readonly unknown[] = readonly unknown[],
> extends Pick<ModuleMetadata, "imports"> {
  readonly name?: string;
  readonly inject?: InjectTokens<TArguments>;
  readonly useFactory: (
    ...arguments_: TArguments
  ) =>
    | DuraxisModuleOptions
    | DuraxisConnectionOptions
    | Promise<DuraxisModuleOptions | DuraxisConnectionOptions>;
}
```

## DuraxisModuleOptions

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/duraxis.interfaces.ts).

```ts
export interface DuraxisModuleOptions {
  readonly driver: StorageDriver | DuraxisDriverFactory;
  readonly entities?: readonly EntityClass[];
  readonly autoLoadEntities?: boolean;
  readonly database?: Omit<DuraxisDatabaseOptions, "storage">;
  readonly schema?: DuraxisOrmOptions["schema"];
  readonly closeStorage?: boolean;
}
```

## DuraxisNestError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/duraxis.errors.ts).

```ts
class DuraxisNestError extends Error {
  constructor(message: string, options?: ErrorOptions);
}
```

## DuraxisRootModuleOptions

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/duraxis.interfaces.ts).

```ts
export interface DuraxisRootModuleOptions extends DuraxisModuleOptions {
  readonly name?: string;
}
```

## ErrorConstructor

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.types.ts).

```ts
export type ErrorConstructor = new (...arguments_: never[]) => Error;
```

## ExistingTransactionError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class ExistingTransactionError extends DuraxisNestError {
  constructor(connectionName: string);
}
```

## getDuraxisDatabaseToken

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/duraxis.tokens.ts).

```ts
function getDuraxisDatabaseToken(connectionName?: string): symbol;
```

## getDuraxisOrmToken

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/duraxis.tokens.ts).

```ts
function getDuraxisOrmToken(connectionName?: string): symbol;
```

## getDuraxisRepositoryToken

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/duraxis.tokens.ts).

```ts
function getDuraxisRepositoryToken<TEntity extends object>(
  entity: EntityClass<TEntity>,
  connectionName?: string,
): symbol;
```

## getDuraxisTransactionManagerToken

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/duraxis.tokens.ts).

```ts
function getDuraxisTransactionManagerToken(connectionName?: string): symbol;
```

## InjectDuraxisDatabase

Application API. [Declaration](../../packages/nestjs/src/duraxis.decorators.ts).

```ts
function InjectDuraxisDatabase(connectionName?: string): ParameterDecorator & PropertyDecorator;
```

## InjectDuraxisOrm

Application API. [Declaration](../../packages/nestjs/src/duraxis.decorators.ts).

```ts
function InjectDuraxisOrm(connectionName?: string): ParameterDecorator & PropertyDecorator;
```

## InjectDuraxisRepository

Application API. [Declaration](../../packages/nestjs/src/duraxis.decorators.ts).

```ts
function InjectDuraxisRepository<TEntity extends object>(
  entity: EntityClass<TEntity>,
  connectionName?: string,
): ParameterDecorator & PropertyDecorator;
```

## InjectDuraxisTransactionManager

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/duraxis.decorators.ts).

```ts
function InjectDuraxisTransactionManager(
  connectionName?: string,
): ParameterDecorator & PropertyDecorator;
```

## NestedTransactionNotSupportedError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class NestedTransactionNotSupportedError extends DuraxisNestError {
  constructor();
}
```

## ReadOnlyTransactionError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class ReadOnlyTransactionError extends DuraxisNestError {
  constructor(operation: string);
}
```

## Transactional

Application API. [Declaration](../../packages/nestjs/src/transactions/transactional.decorator.ts).

```ts
function Transactional(options?: TransactionalOptions): ClassDecorator & MethodDecorator;
```

## TransactionalMethodReturnTypeError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class TransactionalMethodReturnTypeError extends DuraxisNestError {
  constructor(methodName: string);
}
```

## TransactionalOptions

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.types.ts).

```ts
export interface TransactionalOptions {
  readonly concurrency?: TransactionConcurrency;
  readonly lockTimeout?: number;
  readonly snapshotAdvancement?: boolean;
  readonly recoveryClockSkewMs?: number;
  readonly onLocked?: "wait" | "nowait";
  readonly propagation?: TransactionPropagation;
  readonly isolation?: TransactionIsolation;
  readonly readOnly?: boolean;
  readonly timeout?: number;
  readonly rollbackFor?: readonly ErrorConstructor[];
  readonly noRollbackFor?: readonly ErrorConstructor[];
  readonly connectionName?: string;
}
```

## TransactionalProviderNotReadyError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class TransactionalProviderNotReadyError extends DuraxisNestError {
  constructor(methodName: string);
}
```

## TransactionContextClosedError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class TransactionContextClosedError extends DuraxisNestError {
  constructor();
}
```

## TransactionContextManager

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction-context.manager.ts).

```ts
class TransactionContextManager {
  #storage: AsyncLocalStorage<ReadonlyMap<object, TransactionExecutionContext>>;
  transactionIds(): readonly string[];
  current(connectionIdentity: object): TransactionExecutionContext | undefined;
  run<TResult>(
    connectionIdentity: object,
    context: TransactionExecutionContext,
    callback: () => Promise<TResult>,
  ): Promise<TResult>;
  suspend<TResult>(connectionIdentity: object, callback: () => Promise<TResult>): Promise<TResult>;
}
```

## TransactionIsolation

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.types.ts).

```ts
export enum TransactionIsolation {
  DEFAULT = "DEFAULT",
  SNAPSHOT = "SNAPSHOT",
}
```

## TransactionManager

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.manager.ts).

```ts
class TransactionManager {
  #repositories: Map<Function, unknown>;
  #ormFacade: DuraxisORM;
  #accepting: boolean;
  #activePhysicalTransactions: number;
  #shutdown: Promise<void>;
  #shutdownWaiters: Set<() => void>;
  constructor(
    connectionName: string,
    connection: DuraxisNestConnection,
    orm: DuraxisORM,
    contexts: TransactionContextManager,
  );
  get ormProxy(): DuraxisORM;
  getRepository<TEntity extends object>(entity: EntityClass<TEntity>): Repository<TEntity>;
  currentContext(): TransactionExecutionContext | undefined;
  currentStatus(): TransactionStatus | null;
  setRollbackOnly(): void;
  execute<TResult>(
    options: TransactionalOptions,
    methodName: string,
    invocation: () => unknown,
  ): Promise<TResult>;
  resolveRepository<TEntity extends object>(
    entity: EntityClass<TEntity>,
    baseRepository: Repository<TEntity>,
  ): Repository<TEntity>;
  assertWriteAllowed(operation: string): void;
  assertCapturedContext(captured: TransactionExecutionContext | undefined): void;
  track(value: PromiseLike<unknown>): Promise<unknown>;
  rejectMixedTransaction(): never;
  shutdown(timeoutMs?: number): Promise<void>;
}
```

## TransactionManagerNotFoundError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class TransactionManagerNotFoundError extends DuraxisNestError {
  constructor(connectionName: string);
}
```

## TransactionManagerShuttingDownError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class TransactionManagerShuttingDownError extends DuraxisNestError {
  constructor();
}
```

## TransactionPropagation

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.types.ts).

```ts
export enum TransactionPropagation {
  REQUIRED = "REQUIRED",
  REQUIRES_NEW = "REQUIRES_NEW",
  SUPPORTS = "SUPPORTS",
  MANDATORY = "MANDATORY",
  NOT_SUPPORTED = "NOT_SUPPORTED",
  NEVER = "NEVER",
  NESTED = "NESTED",
}
```

## TransactionRequiredError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class TransactionRequiredError extends DuraxisNestError {
  constructor(connectionName: string);
}
```

## TransactionStatus

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.types.ts).

```ts
export interface TransactionStatus {
  readonly connectionName: string;
  readonly active: boolean;
  readonly newTransaction: boolean;
  readonly readOnly: boolean;
  readonly rollbackOnly: boolean;
}
```

## UnawaitedTransactionOperationError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class UnawaitedTransactionOperationError extends DuraxisNestError {
  constructor(options?: ErrorOptions);
}
```

## UnexpectedTransactionRollbackError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class UnexpectedTransactionRollbackError extends DuraxisNestError {
  constructor();
}
```

## UnsupportedMixedTransactionError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class UnsupportedMixedTransactionError extends DuraxisNestError {
  constructor();
}
```

## UnsupportedTransactionIsolationError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class UnsupportedTransactionIsolationError extends DuraxisNestError {
  constructor(isolation: string);
}
```

## UnsupportedTransactionTimeoutError

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/transactions/transaction.errors.ts).

```ts
class UnsupportedTransactionTimeoutError extends DuraxisNestError {
  constructor();
}
```

## withDuraxisBootstrap

Wrap create, init and listen, using `abortOnError: false`. Ready connections close concurrently
on failure, independently of slower initializations. Late providers reuse connection cleanup;
original errors and cleanup failures are preserved. Concurrent scopes are isolated and release
settled initialization references. The wrapper does not replace unrelated provider cleanup or
guarantee graceful termination after a forced kill.

Engine/extension or supporting type. [Declaration](../../packages/nestjs/src/duraxis.bootstrap.ts).

```ts
function withDuraxisBootstrap<T>(callback: () => Promise<T>): Promise<T>;
```
