import { Inject } from "@nestjs/common";
import { DuraxisNestError } from "../duraxis.errors.js";
import { normalizeDuraxisConnectionName } from "../duraxis.tokens.js";
import { TransactionManagerRegistry } from "./transaction-manager.registry.js";
import { TransactionalProviderNotReadyError } from "./transaction.errors.js";
import { transactionalOptions } from "./transactional.metadata.js";

const MANAGERS = Symbol("Duraxis transaction managers");
const MANAGERS_BINDING = Symbol("Duraxis transaction managers binding");
const TRANSACTIONAL_WRAPPER = Symbol("Duraxis transactional wrapper");
const injectablePrototypes = new WeakSet<object>();
const wrappers = new WeakSet<Function>();
const LIFECYCLE_METHODS = new Set<PropertyKey>([
  "onModuleInit",
  "onApplicationBootstrap",
  "onModuleDestroy",
  "beforeApplicationShutdown",
  "onApplicationShutdown",
]);

function resolveTransactionManagers(instance: object): TransactionManagerRegistry | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(instance, MANAGERS_BINDING);

  if (!descriptor) return undefined;

  if (!(descriptor.value instanceof TransactionManagerRegistry))
    throw new DuraxisNestError("Invalid Duraxis transaction managers binding");

  return descriptor.value;
}

function bindTransactionManagers(instance: object, managers: TransactionManagerRegistry): void {
  if (!(managers instanceof TransactionManagerRegistry))
    throw new DuraxisNestError("Invalid Duraxis transaction managers registry");

  const existing = resolveTransactionManagers(instance);

  if (existing && existing !== managers)
    throw new DuraxisNestError(
      "Cannot rebind Duraxis provider to a different transaction managers registry",
    );

  if (existing) return;

  instrumentTransactionalMethods(instance);

  Object.defineProperty(instance, MANAGERS_BINDING, {
    value: managers,
    enumerable: false,
    configurable: false,
    writable: false,
  });
}

function isTransactionalWrapper(method: Function): boolean {
  return wrappers.has(method) || Reflect.getOwnMetadata(TRANSACTIONAL_WRAPPER, method) === true;
}

export function injectTransactionManagers(prototype: object): void {
  if (injectablePrototypes.has(prototype)) return;

  injectablePrototypes.add(prototype);

  Object.defineProperty(prototype, MANAGERS, {
    set(this: object, managers: TransactionManagerRegistry) {
      bindTransactionManagers(this, managers);
    },
  });

  Inject(TransactionManagerRegistry)(prototype, MANAGERS);
}

export function wrapTransactionalMethod(method: Function, property: PropertyKey): Function {
  if (isTransactionalWrapper(method)) return method;

  const wrapped = function (this: object, ...arguments_: readonly unknown[]): unknown {
    const methodName = `${this.constructor.name}.${String(property)}`;
    const managers = resolveTransactionManagers(this);

    if (!managers) throw new TransactionalProviderNotReadyError(methodName);

    const options = transactionalOptions(this, wrapped) ?? {};

    const name = normalizeDuraxisConnectionName(options.connectionName);

    return managers
      .get(name)
      .execute(options, methodName, () => Reflect.apply(method, this, arguments_));
  };

  for (const key of Reflect.getOwnMetadataKeys(method))
    Reflect.defineMetadata(key, Reflect.getOwnMetadata(key, method), wrapped);

  Reflect.defineMetadata(TRANSACTIONAL_WRAPPER, true, wrapped);

  wrappers.add(wrapped);

  return wrapped;
}

export function instrumentTransactionalMethods(target: object): void {
  const visited = new Set<PropertyKey>();

  for (
    let prototype: object | null = target;
    prototype && prototype != Object.prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    for (const property of Reflect.ownKeys(prototype)) {
      if (visited.has(property)) continue;

      visited.add(property);

      if (property == "constructor" || LIFECYCLE_METHODS.has(property)) continue;

      const descriptor = Object.getOwnPropertyDescriptor(prototype, property);
      const method: unknown = descriptor?.value;

      if (typeof method != "function" || !transactionalOptions(target, method)) continue;

      if (isTransactionalWrapper(method)) continue;

      Object.defineProperty(target, property, {
        ...descriptor,
        value: wrapTransactionalMethod(method, property),
      });
    }
  }
}
