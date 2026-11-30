import type { BatchInput } from "./mutation.types.js";
export async function* iterateBatch<T>(
  input: BatchInput<T>,
  signal?: AbortSignal,
): AsyncIterable<T> {
  const iterator =
    Symbol.asyncIterator in Object(input)
      ? (input as AsyncIterable<T>)[Symbol.asyncIterator]()
      : (input as Iterable<T>)[Symbol.iterator]();
  try {
    while (true) {
      signal?.throwIfAborted();
      let cancel = () => {};
      const next = await (signal
        ? new Promise<IteratorResult<T>>((resolve, reject) => {
            cancel = () => reject(signal.reason ?? new Error("Batch cancelled"));
            signal.addEventListener("abort", cancel, { once: true });
            Promise.resolve()
              .then(() => iterator.next())
              .then(resolve, reject);
          }).finally(() => signal.removeEventListener("abort", cancel))
        : iterator.next());
      if (next.done) return;
      yield next.value;
    }
  } finally {
    await iterator.return?.();
  }
}
