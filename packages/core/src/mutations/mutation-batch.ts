import { types } from "node:util";
import type { BatchInput } from "./mutation.types.js";

function method(object: object, key: symbol | string): Function | undefined {
  for (let current: object | null = object; current; current = Object.getPrototypeOf(current)) {
    if (types.isProxy(current)) throw new TypeError("Batch proxies are not supported");

    const descriptor = Object.getOwnPropertyDescriptor(current, key);

    if (!descriptor) continue;

    if (!("value" in descriptor)) throw new TypeError("Batch accessors are not supported");

    if (descriptor.value === undefined) return undefined;

    if (typeof descriptor.value !== "function")
      throw new TypeError("Invalid batch iterator method");

    return descriptor.value;
  }

  return undefined;
}

function inspectItem(value: unknown): void {
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint")
    throw new TypeError("Invalid batch entry");

  if (!value || typeof value !== "object") return;

  if (types.isProxy(value)) throw new TypeError("Batch proxies are not supported");

  const prototype = Object.getPrototypeOf(value);

  if (types.isDate(value) && prototype === Date.prototype && !Reflect.ownKeys(value).length) return;

  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("Batch entries require plain objects");

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;

    if (!("value" in descriptor)) throw new TypeError("Batch accessors are not supported");

    if (
      key === "toJSON" ||
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype" ||
      (key === "then" && typeof descriptor.value === "function")
    )
      throw new TypeError("Unsafe batch property");
  }
}

export async function* iterateBatch<T>(
  input: BatchInput<T>,
  signal?: AbortSignal,
): AsyncIterable<T> {
  if (!input || (typeof input !== "object" && typeof input !== "function") || types.isProxy(input))
    throw new TypeError("Invalid batch input");

  if (Array.isArray(input)) {
    if (
      Object.getPrototypeOf(input) !== Array.prototype ||
      Object.hasOwn(input, Symbol.iterator) ||
      Object.hasOwn(input, Symbol.asyncIterator)
    )
      throw new TypeError("Custom batch array iterators are not supported");

    for (let index = 0; index < input.length; index++) {
      signal?.throwIfAborted();

      const descriptor = Object.getOwnPropertyDescriptor(input, String(index));

      if (!descriptor || !("value" in descriptor))
        throw new TypeError("Batch arrays require dense data properties");

      inspectItem(descriptor.value);

      yield descriptor.value as T;
    }

    return;
  }

  const factory = method(input, Symbol.asyncIterator) ?? method(input, Symbol.iterator);

  if (!factory) throw new TypeError("Batch input must be iterable");

  const iterator: unknown = Reflect.apply(factory, input, []);

  if (!iterator || typeof iterator !== "object" || types.isProxy(iterator))
    throw new TypeError("Invalid batch iterator");

  const advance = method(iterator, "next");

  if (!advance) throw new TypeError("Invalid batch iterator");

  const nextResult = async (): Promise<IteratorResult<T>> => {
    const pending: unknown = Reflect.apply(advance, iterator, []);

    if (pending && typeof pending === "object" && types.isProxy(pending))
      throw new TypeError("Batch proxies are not supported");

    if (!types.isPromise(pending)) inspectItem(pending);

    const result: unknown = types.isPromise(pending) ? await pending : pending;

    inspectItem(result);

    if (!result || typeof result !== "object") throw new TypeError("Invalid batch iterator result");

    return result as IteratorResult<T>;
  };

  try {
    while (true) {
      signal?.throwIfAborted();

      let cancel = () => {};

      const next = await (signal
        ? new Promise<IteratorResult<T>>((resolve, reject) => {
            cancel = () => reject(signal.reason ?? new Error("Batch cancelled"));
            signal.addEventListener("abort", cancel, { once: true });
            nextResult().then(resolve, reject);
          }).finally(() => signal.removeEventListener("abort", cancel))
        : nextResult());

      if (next.done) return;

      inspectItem(next.value);

      yield next.value;
    }
  } finally {
    const close = method(iterator, "return");

    if (close) {
      const result: unknown = Reflect.apply(close, iterator, []);

      if (result && typeof result === "object" && types.isProxy(result))
        throw new TypeError("Batch proxies are not supported");

      if (types.isPromise(result)) await result;
      else inspectItem(result);
    }
  }
}
