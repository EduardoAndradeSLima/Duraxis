import type { StorageDriver } from "@duraxis/storage";
import {
  ResourceScope,
  ResourceExhaustedError,
  OperationCancelledError,
} from "./resource-manager.js";

// Only the traversal's own storage wrapper tracks reads against this exact scope.
const pendingReadScopes = new WeakMap<StorageDriver, ResourceScope>();

export function tracksPendingRead(storage: StorageDriver, resources: ResourceScope): boolean {
  return pendingReadScopes.get(storage) === resources;
}

export interface TraversalOptions {
  readonly maxReferences?: number;
  readonly maxReads?: number;
  readonly maxReadBytes?: number;
  readonly maxWorkingBytes?: number;
  readonly maxObjectBytes?: number;
  readonly maxDurationMs?: number;
  readonly maxDepth?: number;
  readonly maxErrors?: number;
  readonly signal?: AbortSignal;
}

export class TraversalBudget {
  public readonly storage: StorageDriver;
  public readonly signal: AbortSignal;
  public readonly maxDepth: number;
  public readonly maxErrors: number;
  private readonly scope: ResourceScope;
  private readonly retained;
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly controller = new AbortController();
  private readonly deadline: number;
  private pending = 0;
  private closing = false;
  private references = 0;
  private reads = 0;
  private readBytes = 0;
  private workingBytes = 0;
  private readonly maxReferences: number;
  private readonly maxReads: number;
  private readonly maxReadBytes: number;

  public constructor(
    storage: StorageDriver | undefined,
    options: TraversalOptions = {},
    parent?: ResourceScope,
  ) {
    const limits = {
      maxReferences: options.maxReferences ?? 100_000,
      maxReads: options.maxReads ?? 100_000,
      maxReadBytes: options.maxReadBytes ?? 256 * 1024 * 1024,
      maxWorkingBytes: options.maxWorkingBytes ?? 32 * 1024 * 1024,
      maxObjectBytes: options.maxObjectBytes ?? 4 * 1024 * 1024,
      maxDurationMs: options.maxDurationMs ?? 30_000,
      maxDepth: options.maxDepth ?? 128,
      maxErrors: options.maxErrors ?? 100,
    };

    for (const [name, value] of Object.entries(limits))
      if (!Number.isSafeInteger(value) || value < 1)
        throw new RangeError(`Invalid traversal limit: ${name}`);

    this.maxReferences = limits.maxReferences;
    this.maxReads = limits.maxReads;
    this.maxReadBytes = limits.maxReadBytes;
    this.maxDepth = limits.maxDepth;
    this.maxErrors = limits.maxErrors;

    this.deadline = performance.now() + limits.maxDurationMs;

    this.scope = parent
      ? parent.child({ workingBytes: limits.maxWorkingBytes, pendingOperations: 1 })
      : new ResourceScope({ workingBytes: limits.maxWorkingBytes, pendingOperations: 1 });

    this.retained = this.scope.reserve({});

    this.signal = options.signal
      ? AbortSignal.any([options.signal, this.controller.signal])
      : this.controller.signal;

    this.timer = setTimeout(
      () => this.controller.abort(new OperationCancelledError("Traversal deadline exceeded")),
      limits.maxDurationMs,
    );

    this.timer.unref();

    this.storage = {
      capabilities: storage?.capabilities,
      get: async (key, readOptions = {}) => {
        if (!storage) throw new Error("Traversal has no storage source");

        this.reference(key, 0, false);

        const maxBytes = Math.min(
          limits.maxObjectBytes,
          readOptions.maxBytes ?? limits.maxObjectBytes,
        );

        return this.readOperation(async () => {
          const result = await storage.get(key, {
            maxBytes,
            signal: readOptions.signal
              ? AbortSignal.any([this.signal, readOptions.signal])
              : this.signal,
          });

          if (result && result.data.byteLength > maxBytes)
            throw new ResourceExhaustedError("traversalObjectBytes", maxBytes);

          this.consumeBytes(result?.data.byteLength ?? 0);

          return result;
        }, maxBytes * 3);
      },
      put: async () => {
        throw new Error("Verification storage is read-only");
      },
      delete: async () => {
        throw new Error("Verification storage is read-only");
      },
      list: async () => {
        throw new Error("Verification requires incremental traversal");
      },
    };
    pendingReadScopes.set(this.storage, this.scope);
  }

  public consumeBytes(bytes: number): void {
    this.readBytes += bytes;

    if (this.readBytes > this.maxReadBytes)
      throw new ResourceExhaustedError("traversalReadBytes", this.maxReadBytes);
  }

  public async readOperation<T>(
    action: () => Promise<T>,
    bytes: number,
    trackPending = true,
  ): Promise<T> {
    this.check();

    if (++this.reads > this.maxReads)
      throw new ResourceExhaustedError("traversalReads", this.maxReads);

    const reservation = this.scope.reserve({
      workingBytes: bytes,
      ...(trackPending ? { pendingOperations: 1 } : {}),
    });

    this.pending++;

    const task = (async () => {
      try {
        const result = await action();

        this.check();

        return result;
      } finally {
        reservation.release();
        this.pending--;
        if (this.closing && !this.pending) this.scope.close();
      }
    })();

    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        cleanup();
        reject(this.signal.reason);
      };

      const cleanup = () => this.signal.removeEventListener("abort", abort);

      this.signal.addEventListener("abort", abort, { once: true });

      task.then(
        (value) => {
          cleanup();
          resolve(value);
        },
        (cause) => {
          cleanup();
          reject(cause);
        },
      );

      if (this.signal.aborted) abort();
    });
  }

  public get resources(): ResourceScope {
    return this.scope;
  }

  public check(): void {
    this.signal.throwIfAborted();

    if (performance.now() >= this.deadline)
      throw new OperationCancelledError("Traversal deadline exceeded");
  }

  public reference(ref: string, depth = 0, retain = true): void {
    this.check();

    if (depth >= this.maxDepth) throw new ResourceExhaustedError("traversalDepth", this.maxDepth);

    if (++this.references > this.maxReferences)
      throw new ResourceExhaustedError("traversalReferences", this.maxReferences);

    if (retain) this.retain(ref.length * 2 + 64);
  }

  public retain(bytes: number): void {
    this.check();
    this.retained.resize({ workingBytes: this.workingBytes + bytes });
    this.workingBytes += bytes;
  }

  public close(): void {
    pendingReadScopes.delete(this.storage);
    clearTimeout(this.timer);
    this.closing = true;
    if (!this.pending) this.scope.close();
  }
}

export function isTraversalInterruption(error: unknown): boolean {
  return (
    error instanceof ResourceExhaustedError ||
    error instanceof OperationCancelledError ||
    (error instanceof Error && (error.name == "AbortError" || error.name == "TimeoutError")) ||
    (typeof error == "object" &&
      error !== null &&
      "code" in error &&
      error.code == "RESOURCE_LIMIT")
  );
}
