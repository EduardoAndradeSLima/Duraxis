import { serializeJson } from "./json-serialization.js";
import { types } from "node:util";

const typedArrayByteLength = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  "byteLength",
)!.get!;

export type Resource =
  | "workingBytes"
  | "writeBytes"
  | "writes"
  | "resultRows"
  | "resultBytes"
  | "transactions"
  | "queries"
  | "snapshots"
  | "iterators"
  | "pendingOperations"
  | "queuedOperations"
  | "spillBytes";

export type ResourceAmounts = Partial<Record<Resource, number>>;

export interface ResourceLimits {
  readonly maxTransactionLocks: number;
  readonly maxSelectionCandidates: number;
  readonly maxConcurrentTransactions: number;
  readonly maxConcurrentQueries: number;
  readonly maxOpenSnapshots: number;
  readonly maxOpenIterators: number;
  readonly maxPendingOperations: number;
  readonly maxQueuedOperations: number;
  readonly maxPendingWrites: number;
  readonly maxPendingWriteBytes: number;
  readonly maxResultRows: number;
  readonly maxResultBytes: number;
  readonly maxQueryWorkingBytes: number;
  readonly maxTransactionWorkingBytes: number;
  readonly maxDatabaseWorkingBytes: number;
  readonly maxStorageReadBytes: number;
  readonly maxDocumentBytes: number;
  readonly maxDocumentDepth: number;
  readonly maxPredicateDepth: number;
  readonly maxPredicateNodes: number;
  readonly maxTransactionDurationMs: number;
  readonly maxQueryDurationMs: number;
  readonly maxSnapshotLifetimeMs: number;
  readonly maxSpillBytes: number;
}

export const DEFAULT_RESOURCE_LIMITS: Readonly<ResourceLimits> = Object.freeze({
  maxTransactionLocks: 1024,
  maxSelectionCandidates: 4096,
  maxQueuedOperations: 64,
  maxConcurrentTransactions: 64,
  maxConcurrentQueries: 64,
  maxOpenSnapshots: 128,
  maxOpenIterators: 256,
  maxPendingOperations: 256,
  maxPendingWrites: 100_000,
  maxPendingWriteBytes: 64 * 1024 * 1024,
  maxResultRows: 10_000,
  maxResultBytes: 16 * 1024 * 1024,
  maxQueryWorkingBytes: 32 * 1024 * 1024,
  maxTransactionWorkingBytes: 128 * 1024 * 1024,
  maxDatabaseWorkingBytes: 512 * 1024 * 1024,
  maxDocumentBytes: 1024 * 1024,
  maxStorageReadBytes: 4 * 1024 * 1024,
  maxDocumentDepth: 64,
  maxPredicateDepth: 32,
  maxPredicateNodes: 4096,
  maxTransactionDurationMs: 60_000,
  maxQueryDurationMs: 30_000,
  maxSnapshotLifetimeMs: 60_000,
  maxSpillBytes: 256 * 1024 * 1024,
});

export class ResourceExhaustedError extends Error {
  public constructor(
    public readonly resource: string,
    public readonly limit: number,
  ) {
    super(
      `Duraxis resource limit exceeded: ${resource} (limit ${limit}); reduce the workload or explicitly configure a larger budget`,
    );
    this.name = "ResourceExhaustedError";
  }
}

export class OperationCancelledError extends Error {
  public constructor(message = "Duraxis operation cancelled or deadline exceeded") {
    super(message);
    this.name = "OperationCancelledError";
  }
}

export function resourceLimits(options: Partial<ResourceLimits> = {}): Readonly<ResourceLimits> {
  const result = { ...DEFAULT_RESOURCE_LIMITS, ...options };

  for (const [name, value] of Object.entries(result))
    if (!Number.isSafeInteger(value) || value < 1)
      throw new RangeError(`Invalid resource limit: ${name}`);

  return Object.freeze(result);
}

export interface ResourceReservation {
  resize(amounts: ResourceAmounts): void;
  release(): void;
  /** @internal Atomically moves this lease into another live scope. */
  transfer(target: ResourceScope, amounts: ResourceAmounts): ResourceReservation;
}

export class ResourceScope {
  private readonly usage: ResourceAmounts = {};
  private readonly high: ResourceAmounts = {};
  private readonly children = new Set<ResourceScope>();
  private readonly chain: readonly ResourceScope[];
  private closed = false;

  public constructor(
    private readonly limits: ResourceAmounts,
    private readonly parent?: ResourceScope,
  ) {
    this.chain = parent ? [this, ...parent.chain] : [this];
    parent?.children.add(this);
  }

  public child(limits: ResourceAmounts): ResourceScope {
    this.assertOpen();
    return new ResourceScope(limits, this);
  }

  private assertOpen(): void {
    if (this.closed) throw new OperationCancelledError("Resource scope is closed");
  }

  private change(delta: ResourceAmounts): void {
    const entries = Object.entries(delta) as [Resource, number][];

    for (const scope of this.chain) {
      scope.assertOpen();
      for (const [key, value] of entries) {
        const next = (scope.usage[key] ?? 0) + value;

        if (next < 0) throw new Error("Resource accounting underflow");

        if (next > (scope.limits[key] ?? Number.MAX_SAFE_INTEGER))
          throw new ResourceExhaustedError(key, scope.limits[key]!);
      }
    }

    for (const scope of this.chain)
      for (const [key, value] of entries) {
        scope.usage[key] = (scope.usage[key] ?? 0) + value;
        scope.high[key] = Math.max(scope.high[key] ?? 0, scope.usage[key]!);
      }
  }

  public reserve(initial: ResourceAmounts): ResourceReservation {
    const reservation = this.createReservation({});
    reservation.resize(initial);
    return reservation;
  }

  private createReservation(initialHeld: ResourceAmounts): ResourceReservation {
    let held: ResourceAmounts = { ...initialHeld };
    let released = false;

    const resize = (amounts: ResourceAmounts) => {
      if (released || this.closed) throw new OperationCancelledError("Reservation is closed");
      const delta: ResourceAmounts = {};

      for (const key of new Set([...Object.keys(held), ...Object.keys(amounts)]) as Set<Resource>) {
        const amount = amounts[key] ?? 0;

        if (!Number.isSafeInteger(amount) || amount < 0)
          throw new RangeError("Invalid resource reservation");

        delta[key] = amount - (held[key] ?? 0);
      }

      this.change(delta);
      held = { ...amounts };
    };

    return {
      resize,
      transfer: (target, amounts) => {
        if (released || this.closed) throw new OperationCancelledError("Reservation is closed");
        this.transferUsage(target, held, amounts);
        released = true;
        held = {};
        return target.adoptTransferred(amounts);
      },
      release: () => {
        if (released) return;
        released = true;
        if (!this.closed)
          this.change(
            Object.fromEntries(Object.entries(held).map(([key, value]) => [key, -value])),
          );
        held = {};
      },
    };
  }

  private adoptTransferred(amounts: ResourceAmounts): ResourceReservation {
    return this.createReservation(amounts);
  }

  private transferUsage(
    target: ResourceScope,
    sourceAmounts: ResourceAmounts,
    targetAmounts: ResourceAmounts,
  ): void {
    target.assertOpen();
    const deltas = new Map<ResourceScope, ResourceAmounts>();
    for (const scope of this.chain) {
      const delta = deltas.get(scope) ?? {};
      for (const [resource, amount] of Object.entries(sourceAmounts) as [Resource, number][])
        delta[resource] = (delta[resource] ?? 0) - amount;
      deltas.set(scope, delta);
    }
    for (const scope of target.chain) {
      const delta = deltas.get(scope) ?? {};
      for (const [resource, amount] of Object.entries(targetAmounts) as [Resource, number][]) {
        if (!Number.isSafeInteger(amount) || amount < 0)
          throw new RangeError("Invalid resource reservation");
        delta[resource] = (delta[resource] ?? 0) + amount;
      }
      deltas.set(scope, delta);
    }
    for (const [scope, delta] of deltas)
      for (const [resource, amount] of Object.entries(delta) as [Resource, number][]) {
        const next = (scope.usage[resource] ?? 0) + amount;
        if (next < 0) throw new Error("Resource accounting underflow");
        if (next > (scope.limits[resource] ?? Number.MAX_SAFE_INTEGER))
          throw new ResourceExhaustedError(resource, scope.limits[resource]!);
      }
    for (const [scope, delta] of deltas)
      for (const [resource, amount] of Object.entries(delta) as [Resource, number][]) {
        scope.usage[resource] = (scope.usage[resource] ?? 0) + amount;
        scope.high[resource] = Math.max(scope.high[resource] ?? 0, scope.usage[resource]!);
      }
  }

  public metrics(): { current: ResourceAmounts; highWater: ResourceAmounts } {
    return { current: { ...this.usage }, highWater: { ...this.high } };
  }

  public close(): void {
    if (this.closed) return;
    for (const child of [...this.children]) child.close();

    this.change(
      Object.fromEntries(Object.entries(this.usage).map(([key, value]) => [key, -value])),
    );

    this.closed = true;
    this.parent?.children.delete(this);
  }
}

export function databaseScope(limits: ResourceLimits): ResourceScope {
  return new ResourceScope({
    workingBytes: limits.maxDatabaseWorkingBytes,
    transactions: limits.maxConcurrentTransactions,
    queries: limits.maxConcurrentQueries,
    snapshots: limits.maxOpenSnapshots,
    iterators: limits.maxOpenIterators,
    pendingOperations: limits.maxPendingOperations,
    queuedOperations: limits.maxQueuedOperations,
  });
}

export function estimateBytes(
  value: unknown,
  maximum = 128 * 1024 * 1024,
  maxDepth = 64,
  inspect?: (value: unknown, depth: number) => void,
): number {
  let bytes = 0;

  const ancestors = new Set<object>();

  type Frame = { object: object; keys: string[]; offset: number; depth: number };
  const stack: Frame[] = [];
  let item = value,
    depth = 0;
  for (;;) {
    if (depth > maxDepth) throw new ResourceExhaustedError("documentDepth", maxDepth);
    if (item !== null && typeof item === "object" && types.isProxy(item))
      throw new TypeError("Proxy values are not supported");
    if (item !== null && typeof item === "object") {
      for (
        let prototype = Object.getPrototypeOf(item);
        prototype;
        prototype = Object.getPrototypeOf(prototype)
      )
        if (types.isProxy(prototype)) throw new TypeError("Proxy prototypes are not supported");
    }
    if (Array.isArray(item) && item.length > maximum / 16)
      throw new ResourceExhaustedError("workingBytes", maximum);
    inspect?.(item, depth);
    if (typeof item === "string") bytes += item.length * 2 + 24;
    else if (item == null || typeof item !== "object") bytes += 16;
    else if (types.isUint8Array(item)) bytes += typedArrayByteLength.call(item) + 64;
    else if (types.isDate(item)) bytes += 32;
    else {
      if (ancestors.has(item)) throw new TypeError("Cyclic values are not supported");
      ancestors.add(item);
      bytes += 64;
      stack.push({ object: item, keys: Object.keys(item), offset: 0, depth });
    }

    if (bytes > maximum) throw new ResourceExhaustedError("workingBytes", maximum);

    while (stack.length) {
      const frame = stack[stack.length - 1]!;

      if (frame.offset === frame.keys.length) {
        ancestors.delete(frame.object);
        stack.pop();
        continue;
      }

      const key = frame.keys[frame.offset++]!;

      if (key === "__proto__") throw new TypeError("Unsafe object property");

      const descriptor = Object.getOwnPropertyDescriptor(frame.object, key)!;

      if (!("value" in descriptor)) throw new TypeError("Document accessors are not supported");

      bytes += key.length * 2 + 32;

      if (bytes > maximum) throw new ResourceExhaustedError("workingBytes", maximum);

      item = descriptor.value;
      depth = frame.depth + 1;

      break;
    }

    if (!stack.length) break;
  }

  return bytes;
}

export function materialize<T>(
  scope: ResourceScope,
  limits: ResourceLimits,
): { add(value: T): void; close(): void } {
  const reservation = scope.reserve({});

  let rows = 0;
  let bytes = 0;
  let working = 0;

  return {
    add(value) {
      if (rows + 1 > limits.maxResultRows)
        throw new ResourceExhaustedError("resultRows", limits.maxResultRows);

      const size = estimateBytes(value, limits.maxQueryWorkingBytes, limits.maxDocumentDepth + 4);

      reservation.resize({ workingBytes: working + size * 8 });

      let encoded: string | undefined;

      try {
        encoded = serializeJson(value, limits.maxResultBytes - bytes, () => {
          throw new ResourceExhaustedError("resultBytes", limits.maxResultBytes);
        });
      } finally {
        reservation.resize({ workingBytes: working + size });
      }

      if (encoded === undefined) throw new TypeError("Result is not JSON serializable");

      const next = bytes + Buffer.byteLength(encoded);

      if (next > limits.maxResultBytes)
        throw new ResourceExhaustedError("resultBytes", limits.maxResultBytes);

      working += size;
      bytes = next;
      rows++;
    },
    close: () => reservation.release(),
  };
}
