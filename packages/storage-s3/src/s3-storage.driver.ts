import { OWNED_PREFIX, RuntimeOwnership } from "./runtime-ownership.js";
import { setTimeout as delay } from "node:timers/promises";
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  type HeadObjectCommandOutput,
} from "@aws-sdk/client-s3";
import {
  assertStorageKey,
  storageDataView,
  captureWriteCondition,
  StorageError,
  captureStorageRange,
  verifyStorageRange,
  type StorageRange,
  type StorageRangeReadOptions,
  type StorageRangeObject,
  type StorageDriver,
  type StorageDriverMetrics,
  type StorageObject,
  type StorageObjectInfo,
  type StorageInventoryObjectInfo,
  type WriteOptions,
  type WriteResult,
  type DeleteOptions,
  type DeleteResult,
} from "@duraxis/storage";

import { validateOptions, type S3StorageDriverOptions } from "./s3-storage.options.js";

import {
  HEADER_BYTES,
  decodeObject,
  encodeObject,
  isVersion,
  objectState,
  requireVersion,
} from "./s3-object.codec.js";

import {
  errorName,
  isConditionalConflict,
  isMissingKey,
  isRetryableRead,
  mapS3Error,
  statusCode,
} from "./s3-error.mapper.js";

type MutableMetrics = { -readonly [Key in keyof StorageDriverMetrics]: StorageDriverMetrics[Key] };

const CONFLICT = { success: false, reason: "conflict" } as const;

const MAX_OBJECT_BYTES = 16 * 1024 * 1024;
const MAX_PENDING_OPERATIONS = 4096;

export class S3StorageDriver implements StorageDriver {
  public readonly capabilities: {
    readonly boundedReads: true;
    readonly singleRuntime: boolean;
    readonly maxReadAttempts: number;
    readonly costProfile: "s3";
    readonly authenticatedRanges: true;
  };

  readonly #ownership?: RuntimeOwnership;
  readonly #recoveryReadOnly: boolean;
  readonly #maxObjectBytes: number;
  readonly #maxPendingOperations: number;
  readonly #client: S3Client;
  readonly #bucket: string;
  readonly #prefix: string;
  readonly #readAttempts: number;
  readonly #requestTimeoutMs: number;
  readonly #metrics: MutableMetrics = {
    reads: 0,
    writes: 0,
    deletes: 0,
    lists: 0,
    bytesRead: 0,
    bytesWritten: 0,
    synchronizationWaitMs: 0,
  };

  #bufferBytes = 0;
  #closing = false;
  #active = 0;
  #drain?: () => void;
  #closePromise?: Promise<void>;

  public constructor(options: S3StorageDriverOptions) {
    const prefix = validateOptions(options);
    const experimental = options.experimentalMultiRuntime === true;

    this.#recoveryReadOnly = options.recoveryReadOnly === true;
    this.#prefix = `${OWNED_PREFIX}${Buffer.from(prefix).toString("base64url") || "_"}/data/`;

    this.capabilities = Object.freeze({
      boundedReads: true,
      singleRuntime: !experimental,
      costProfile: "s3",
      authenticatedRanges: true,
      maxReadAttempts: options.client?.maxAttempts ?? 3,
    });

    this.#maxObjectBytes = options.maxObjectBytes ?? MAX_OBJECT_BYTES;
    this.#maxPendingOperations = options.maxPendingOperations ?? MAX_PENDING_OPERATIONS;

    this.#bucket = options.bucket;

    this.#readAttempts = options.client?.maxAttempts ?? 3;

    if (!Number.isSafeInteger(this.#readAttempts) || this.#readAttempts < 1)
      throw new RangeError("Invalid S3 read attempt limit");

    this.#requestTimeoutMs = options.requestTimeoutMs ?? 10000;

    this.#client = new S3Client({
      ...options.client,
      ...(options.client?.credentials ? { credentials: { ...options.client.credentials } } : {}),
      maxAttempts: 1,
    });

    this.#ownership = new RuntimeOwnership(
      this.#client,
      this.#bucket,
      this.#prefix.slice(0, -5) + "runtime",
      this.#requestTimeoutMs,
      prefix,
      experimental,
      this.#recoveryReadOnly,
    );
  }

  public getMetrics(): Readonly<StorageDriverMetrics> {
    return { ...this.#metrics };
  }

  public get(
    key: string,
    options: { readonly signal?: AbortSignal; readonly maxBytes?: number } = {},
  ): Promise<StorageObject | null> {
    options = { ...options };

    return this.operate(async () => {
      const physicalKey = this.key(key);

      options.signal?.throwIfAborted();

      if (
        options.maxBytes !== undefined &&
        (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 0)
      )
        throw new RangeError("Invalid read byte limit");

      this.#metrics.reads++;

      let physicalBytesRead = 0,
        physicalRequests = 0;

      const result = await this.request(
        (signal) =>
          this.read(async () => {
            physicalRequests++;

            let response;

            try {
              response = await this.#client.send(
                new GetObjectCommand({ Bucket: this.#bucket, Key: physicalKey }),
                { abortSignal: signal },
              );
            } catch (error) {
              if (isMissingKey(error)) return null;
              throw error;
            }

            let releaseBuffer = () => {};
            let releaseAbort = () => {};

            try {
              const state = objectState(response.Metadata, `${this.#bucket}/${physicalKey}`);

              const version = requireVersion(response.ETag);

              if (!response.Body) throw new StorageError("Missing S3 response body", "CORRUPTION");

              const maximum =
                Math.min(options.maxBytes ?? this.#maxObjectBytes, this.#maxObjectBytes) +
                HEADER_BYTES;

              if (response.ContentLength != null && response.ContentLength > maximum)
                throw new StorageError("S3 object exceeds single-object limit", "RESOURCE_LIMIT");

              if (!(Symbol.asyncIterator in response.Body))
                throw new StorageError("S3 body does not support incremental reads", "CORRUPTION");

              const declaredLength = response.ContentLength;

              if (
                declaredLength !== undefined &&
                (!Number.isSafeInteger(declaredLength) || declaredLength < HEADER_BYTES)
              )
                throw new StorageError("Invalid S3 content length", "CORRUPTION");

              const admittedLength = declaredLength ?? maximum;

              releaseBuffer = this.reserveBuffer(admittedLength * 3);

              const abortBody = () => {
                if (
                  response.Body &&
                  "destroy" in response.Body &&
                  typeof response.Body.destroy === "function"
                )
                  response.Body.destroy(
                    new StorageError("S3 response body request timed out or cancelled", "TIMEOUT"),
                  );
              };

              signal.addEventListener("abort", abortBody, { once: true });

              releaseAbort = () => signal.removeEventListener("abort", abortBody);

              if (signal.aborted) abortBody();

              const chunks: Uint8Array[] = [];

              let total = 0;

              for await (const chunk of response.Body as AsyncIterable<unknown>) {
                signal.throwIfAborted();

                if (!(chunk instanceof Uint8Array))
                  throw new StorageError("Invalid S3 body chunk", "CORRUPTION");

                if (chunks.length >= 4096 || total + chunk.byteLength > admittedLength)
                  throw new StorageError("S3 body exceeds byte limit", "RESOURCE_LIMIT");

                total += chunk.byteLength;

                physicalBytesRead += chunk.byteLength;

                chunks.push(chunk);
              }

              signal.throwIfAborted();

              if (declaredLength !== undefined && total != declaredLength)
                throw new StorageError("Truncated S3 body", "CORRUPTION");

              const bytes = Buffer.concat(chunks, total);

              if (
                !bytes
                  .subarray(0, HEADER_BYTES)
                  .equals(Buffer.from(response.Metadata!["duraxis-header"], "base64"))
              )
                throw new StorageError("S3 header and metadata disagree", "CORRUPTION");

              const data = decodeObject(bytes, `${this.#bucket}/${physicalKey}`, state);

              return state == "deleted"
                ? null
                : Object.defineProperties(
                    { data, version },
                    {
                      physicalBytesRead: { value: physicalBytesRead },
                      physicalRequests: { value: physicalRequests },
                    },
                  );
            } finally {
              releaseAbort();
              releaseBuffer();

              if (
                response.Body &&
                "destroy" in response.Body &&
                typeof response.Body.destroy == "function"
              )
                response.Body.destroy();
            }
          }),
        options.signal,
      );

      if (result) this.#metrics.bytesRead += result.data.byteLength;

      return result;
    });
  }

  public getRange(
    key: string,
    range: StorageRange,
    options: StorageRangeReadOptions,
  ): Promise<StorageRangeObject | null> {
    ({ range, options } = captureStorageRange(range, options));

    return this.operate(async () => {
      const physicalKey = this.key(key);

      const start = HEADER_BYTES + range.offset,
        end = start + range.length - 1;

      let physicalBytesRead = 0,
        physicalRequests = 0;

      return this.request(
        (signal) =>
          this.read(async () => {
            this.#metrics.reads++;

            physicalRequests++;

            let response;

            try {
              response = await this.#client.send(
                new GetObjectCommand({
                  Bucket: this.#bucket,
                  Key: physicalKey,
                  Range: `bytes=${start}-${end}`,
                  ...(options.expectedVersion ? { IfMatch: options.expectedVersion } : {}),
                }),
                { abortSignal: signal },
              );
            } catch (error) {
              if (isMissingKey(error)) return null;

              if (isConditionalConflict(error))
                throw new StorageError("S3 range version mismatch", "CORRUPTION");

              throw error;
            }

            let release = () => {};

            const body = response.Body;

            const abort = () => {
              if (body && "destroy" in body && typeof body.destroy === "function") body.destroy();
            };

            try {
              const state = objectState(response.Metadata, `${this.#bucket}/${physicalKey}`);

              if (state === "deleted")
                throw new StorageError("Range references deleted object", "CORRUPTION");

              const version = requireVersion(response.ETag);

              const header = Buffer.from(response.Metadata!["duraxis-header"]!, "base64");

              const sizeBig = header.readBigUInt64BE(16);

              if (sizeBig > BigInt(this.#maxObjectBytes))
                throw new StorageError("S3 range object exceeds limit", "RESOURCE_LIMIT");

              const size = Number(sizeBig);

              if (
                response.$metadata.httpStatusCode !== 206 ||
                response.ContentRange !== `bytes ${start}-${end}/${size + HEADER_BYTES}` ||
                response.ContentLength !== range.length ||
                !body ||
                !(Symbol.asyncIterator in body)
              )
                throw new StorageError("Invalid S3 range response", "CORRUPTION");

              release = this.reserveBuffer(range.length * 3);

              signal.addEventListener("abort", abort, { once: true });
              signal.throwIfAborted();

              const chunks: Uint8Array[] = [];

              let total = 0;

              for await (const chunk of body as AsyncIterable<unknown>) {
                signal.throwIfAborted();

                if (
                  !(chunk instanceof Uint8Array) ||
                  total + chunk.byteLength > range.length ||
                  chunks.length >= 4096
                )
                  throw new StorageError("Invalid or oversized S3 range body", "CORRUPTION");

                total += chunk.byteLength;
                physicalBytesRead += chunk.byteLength;

                this.#metrics.bytesRead += chunk.byteLength;

                chunks.push(chunk);
              }

              const data = new Uint8Array(Buffer.concat(chunks, total));

              verifyStorageRange(data, range, options, version, size);

              return {
                data,
                version,
                offset: range.offset,
                objectSize: size,
                physicalBytesRead,
                physicalRequests,
              };
            } finally {
              signal.removeEventListener("abort", abort);
              abort();
              release();
            }
          }),
        options.signal,
      );
    });
  }

  public put(key: string, data: Uint8Array, options: WriteOptions): Promise<WriteResult> {
    return this.operate(async () => {
      this.assertWritable();

      const physicalKey = this.key(key);

      data = storageDataView(data);

      if (data.byteLength > this.#maxObjectBytes)
        throw new StorageError("S3 object exceeds byte limit", "RESOURCE_LIMIT");

      if (data.byteLength > 5 * 1024 ** 3 - HEADER_BYTES)
        throw new StorageError("S3 object is too large", "RESOURCE_LIMIT");

      options = { condition: captureWriteCondition(options?.condition) };

      this.#metrics.writes++;

      if (options.condition.type == "if-version" && !isVersion(options.condition.version))
        return CONFLICT;

      const logicalBytes = data.byteLength;

      const release = this.reserveBuffer((data.byteLength + HEADER_BYTES) * 2);

      try {
        const body = encodeObject(data, `${this.#bucket}/${physicalKey}`, "live");

        if (
          options.condition.type == "if-version" &&
          !(await this.matchesLiveVersion(physicalKey, options.condition.version))
        )
          return CONFLICT;

        const initial = await this.write(
          physicalKey,
          body,
          "live",
          options.condition.type == "if-absent" ? undefined : options.condition.version,
        );

        let result = initial;

        if (!initial.success && options.condition.type == "if-absent") {
          const current = await this.head(physicalKey);

          if (
            current &&
            objectState(current.Metadata, `${this.#bucket}/${physicalKey}`) == "deleted"
          )
            result = await this.write(physicalKey, body, "live", requireVersion(current.ETag));
        }

        if (result.success) this.#metrics.bytesWritten += logicalBytes;

        return result;
      } finally {
        release();
      }
    });
  }

  public delete(key: string, options: DeleteOptions): Promise<DeleteResult> {
    return this.operate(async () => {
      this.assertWritable();
      const physicalKey = this.key(key);

      options = { condition: captureWriteCondition(options?.condition) };
      this.#metrics.deletes++;

      if (options.condition.type == "if-absent") {
        const current = await this.head(physicalKey);

        return !current ||
          objectState(current.Metadata, `${this.#bucket}/${physicalKey}`) == "deleted"
          ? { success: true }
          : CONFLICT;
      }

      if (!isVersion(options.condition.version)) return CONFLICT;

      if (!(await this.matchesLiveVersion(physicalKey, options.condition.version))) return CONFLICT;

      const result = await this.write(
        physicalKey,
        encodeObject(new Uint8Array(), `${this.#bucket}/${physicalKey}`, "deleted"),
        "deleted",
        options.condition.version,
      );

      return result.success ? { success: true } : result;
    });
  }

  public async *iterateInventory(
    prefix: string,
    options: { readonly pageSize?: number; readonly signal?: AbortSignal } = {},
  ): AsyncIterable<StorageInventoryObjectInfo> {
    options = { ...options };
    if (
      typeof prefix != "string" ||
      prefix.includes("\0") ||
      Buffer.from(prefix).toString() != prefix
    )
      throw new StorageError("Invalid storage prefix", "INVALID_KEY");

    const size = options.pageSize ?? 256;

    if (!Number.isSafeInteger(size) || size < 1 || size > 1000)
      throw new RangeError("Invalid listing page size");

    const physicalPrefix = this.#prefix + prefix;

    if (Buffer.byteLength(physicalPrefix) > 1024)
      throw new StorageError("Storage prefix is too long", "INVALID_KEY");

    this.#metrics.lists++;

    let token: string | undefined;
    let pages = 0;

    do {
      options.signal?.throwIfAborted();

      if (++pages > 100_000)
        throw new StorageError("S3 listing page limit exceeded", "RESOURCE_LIMIT");

      const page = await this.operate(() =>
        this.request(
          (signal) =>
            this.read(() =>
              this.#client.send(
                new ListObjectsV2Command({
                  Bucket: this.#bucket,
                  Prefix: physicalPrefix,
                  ContinuationToken: token,
                  MaxKeys: size,
                }),
                { abortSignal: signal },
              ),
            ),
          options.signal,
        ),
      );

      for (const item of page.Contents ?? []) {
        options.signal?.throwIfAborted();

        if (!item.Key?.startsWith(physicalPrefix))
          throw new StorageError("Invalid S3 listing key", "CORRUPTION");

        const key = item.Key.slice(this.#prefix.length);

        this.key(key);

        const createdAt = item.LastModified?.getTime();

        if (createdAt == null || !Number.isSafeInteger(createdAt) || createdAt < 0)
          throw new StorageError("Missing or invalid S3 object timestamp", "CORRUPTION");

        yield {
          key,
          version: requireVersion(item.ETag),
          createdAt,
          logicalState: "unverified" as const,
        };
      }

      const next = page.IsTruncated ? page.NextContinuationToken : undefined;

      if (page.IsTruncated && (!next || next == token))
        throw new StorageError("Invalid S3 pagination token", "CORRUPTION");

      token = next;
    } while (token);
  }

  public async *iterate(
    prefix: string,
    options: { readonly pageSize?: number; readonly signal?: AbortSignal } = {},
  ): AsyncIterable<StorageObjectInfo> {
    options = { ...options };

    const batch: StorageObjectInfo[] = [];

    const inspect = () =>
      this.operate(async () => {
        const results = await Promise.allSettled(
          batch.splice(0).map(async (item) => {
            const physicalKey = this.key(item.key);
            const head = await this.head(physicalKey);

            if (!head || objectState(head.Metadata, `${this.#bucket}/${physicalKey}`) == "deleted")
              return null;

            const createdAt = head.LastModified?.getTime();

            if (createdAt == null || !Number.isSafeInteger(createdAt) || createdAt < 0)
              throw new StorageError("Missing or invalid S3 object timestamp", "CORRUPTION");

            return { key: item.key, version: requireVersion(head.ETag), createdAt };
          }),
        );

        for (const result of results) if (result.status == "rejected") throw result.reason;

        return results.flatMap((result) =>
          result.status == "fulfilled" && result.value ? [result.value] : [],
        );
      });

    for await (const item of this.iterateInventory(prefix, options)) {
      batch.push(item);

      if (batch.length < 16) continue;

      for (const entry of await inspect()) {
        options.signal?.throwIfAborted();
        yield entry;
      }
    }

    if (batch.length)
      for (const entry of await inspect()) {
        options.signal?.throwIfAborted();
        yield entry;
      }
  }

  public async list(prefix: string): Promise<readonly StorageObjectInfo[]> {
    const result = new Map<string, StorageObjectInfo>();

    for await (const entry of this.iterate(prefix, { pageSize: 1000 })) {
      if (result.size >= 100_000)
        throw new StorageError("Listing limit exceeded; use iterate()", "RESOURCE_LIMIT");

      result.set(entry.key, entry);
    }

    return [...result.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  public close(): Promise<void> {
    if (!this.#closePromise) {
      this.#closing = true;

      this.#closePromise = (async () => {
        if (this.#active > 0)
          await new Promise<void>((resolve) => {
            this.#drain = resolve;
          });

        try {
          await this.#ownership?.release();
        } finally {
          this.#client.destroy();
        }
      })();
    }

    return this.#closePromise;
  }

  private assertWritable(): void {
    if (this.#recoveryReadOnly)
      throw new StorageError("Offline recovery storage is read-only", "ACCESS_DENIED");
  }

  private reserveBuffer(bytes: number): () => void {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || this.#bufferBytes + bytes > 64 * 1024 * 1024)
      throw new StorageError("S3 buffered-byte limit exceeded", "RESOURCE_LIMIT");

    this.#bufferBytes += bytes;

    let released = false;

    return () => {
      if (!released) {
        released = true;
        this.#bufferBytes -= bytes;
      }
    };
  }

  private async operate<TResult>(callback: () => Promise<TResult>): Promise<TResult> {
    if (this.#active >= this.#maxPendingOperations)
      throw new StorageError("S3 operation admission limit exceeded", "RESOURCE_LIMIT");

    if (this.#closing) throw new StorageError("S3 storage driver is closed", "CLOSED");

    this.#active++;

    try {
      return await callback();
    } finally {
      if (--this.#active == 0) this.#drain?.();
    }
  }

  private key(key: string): string {
    assertStorageKey(key);

    const physical = this.#prefix + key;

    if (Buffer.from(key).toString() != key || Buffer.byteLength(physical) > 1024)
      throw new StorageError("S3 storage key is invalid or too long", "INVALID_KEY");

    return physical;
  }

  private async request<TResult>(
    callback: (signal: AbortSignal) => Promise<TResult>,
    parent?: AbortSignal,
  ): Promise<TResult> {
    await this.#ownership?.acquire();

    parent?.throwIfAborted();

    const controller = new AbortController();

    const timer = setTimeout(
      () => controller.abort(new DOMException("S3 request deadline exceeded", "TimeoutError")),
      this.#requestTimeoutMs,
    );

    timer.unref();

    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;

    try {
      return await callback(signal);
    } finally {
      clearTimeout(timer);
    }
  }

  private async read<TResult>(callback: () => Promise<TResult>): Promise<TResult> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await callback();
      } catch (error) {
        if (attempt >= this.#readAttempts || !isRetryableRead(error)) throw mapS3Error(error);

        await delay(Math.floor(Math.random() * Math.min(1000, 50 * 2 ** (attempt - 1))));
      }
    }
  }

  private async head(key: string): Promise<HeadObjectCommandOutput | null> {
    return await this.request((signal) =>
      this.read(async () => {
        try {
          return await this.#client.send(
            new HeadObjectCommand({ Bucket: this.#bucket, Key: key }),
            { abortSignal: signal },
          );
        } catch (error) {
          if (isMissingKey(error)) return null;

          if (statusCode(error) != 404 || errorName(error) != "NotFound") throw error;

          const listed = await this.#client.send(
            new ListObjectsV2Command({ Bucket: this.#bucket, Prefix: key, MaxKeys: 1 }),
            { abortSignal: signal },
          );

          if (!listed.Contents?.some((item) => item.Key == key)) return null;

          throw new StorageError("S3 object changed during metadata lookup", "UNAVAILABLE", {
            cause: error,
          });
        }
      }),
    );
  }

  private async matchesLiveVersion(key: string, version: string): Promise<boolean> {
    const current = await this.head(key);

    return (
      current != null &&
      objectState(current.Metadata, `${this.#bucket}/${key}`) == "live" &&
      requireVersion(current.ETag) == version
    );
  }

  private async write(
    key: string,
    body: Uint8Array,
    state: "live" | "deleted",
    version?: string,
  ): Promise<WriteResult> {
    try {
      const result = await this.request((signal) =>
        this.#client.send(
          new PutObjectCommand({
            Bucket: this.#bucket,
            Key: key,
            Body: body,
            ContentType: "application/octet-stream",
            Metadata: {
              "duraxis-format": "1",
              "duraxis-state": state,
              "duraxis-header": Buffer.from(body.subarray(0, HEADER_BYTES)).toString("base64"),
            },
            ...(version == null ? { IfNoneMatch: "*" } : { IfMatch: version }),
          }),
          { abortSignal: signal },
        ),
      );

      if (!isVersion(result.ETag))
        throw new StorageError("S3 write outcome lacks a usable ETag", "OUTCOME_UNKNOWN");

      return { success: true, version: result.ETag };
    } catch (error) {
      if (isConditionalConflict(error) && (!isMissingKey(error) || version != null))
        return CONFLICT;

      this.#ownership?.retain();
      throw mapS3Error(error, true);
    }
  }
}
