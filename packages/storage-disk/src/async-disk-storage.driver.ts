import { verifyStableDirectory, createStableDirectoryMarker } from "./stable-format.js";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";

import {
  mkdir,
  open,
  opendir,
  realpath,
  rename,
  rm,
  stat,
  truncate,
  type FileHandle,
} from "node:fs/promises";

import {
  assertStorageKey,
  captureWriteCondition,
  assertStorageData,
  storageDataView,
  StorageError,
  captureStorageRange,
  type StorageRange,
  type StorageRangeReadOptions,
  type StorageRangeObject,
  type DeleteOptions,
  type DeleteResult,
  type StorageDriver,
  type StorageDriverMetrics,
  type StorageObject,
  type StorageObjectInfo,
  type WriteOptions,
  type WriteResult,
} from "@duraxis/storage";
import { registerBuiltInStorageDriver } from "@duraxis/storage/internal/driver-provenance";

import {
  replayJournal,
  readPhysicalObject,
  encodeJournalFrame,
  encodePhysicalObject,
  sha256,
  type JournalPayload,
  type StoredMetadata,
} from "./disk-format.js";

import {
  DirectoryOwnership,
  manuallyRecoverOwnership,
  normalizeOwnershipRecovery,
  validateManualRecoveryConfirmation,
  type NormalizedOwnershipRecovery,
  type OwnershipRecoveryOptions,
  type RecoverOwnershipOptions,
} from "./ownership.js";

const JOURNAL_FILE = "journal.log";
const PREVIOUS_JOURNAL = "journal.previous";
const NEXT_JOURNAL = "journal.next";
const OBJECTS_DIRECTORY = "objects";

const MAX_KEY_BYTES = 4096;
const MAX_OBJECT_BYTES = 256 * 1024 * 1024;
const MAX_JOURNAL_BYTES = 1024 * 1024 * 1024;

export type { OwnershipRecoveryOptions, RecoverOwnershipOptions } from "./ownership.js";

export type DiskFaultPoint =
  | "after-directory-create"
  | "after-directory-sync"
  | "after-compaction-sync"
  | "after-previous-journal-rename"
  | "after-previous-journal-sync"
  | "after-current-journal-rename"
  | "after-object-sync"
  | "after-object-publish"
  | "after-object-directory-sync"
  | "after-journal-write"
  | "after-journal-sync"
  | "after-journal-rotation";

export interface DiskFaultContext {
  readonly operation: "put" | "delete" | "compact" | "initialize";
  readonly key?: string;
}

export interface AsyncDiskStorageOptions {
  readonly directory: string;
  readonly requireDirectorySync?: boolean;
  readonly ownershipRecovery?: OwnershipRecoveryOptions;
  readonly maxKeyBytes?: number;
  readonly maxObjectBytes?: number;
  readonly maxJournalBytes?: number;
  readonly maxMetadataBytes?: number;
  readonly maxQueuedOperations?: number;
  readonly maxQueuedBytes?: number;
  readonly nodeCacheHint?: number;
  readonly faultInjector?: (
    point: DiskFaultPoint,
    context: DiskFaultContext,
  ) => void | Promise<void>;
}

export interface DiskDurabilityCapabilities {
  readonly fileDataSync: true;
  readonly directoryEntrySync: boolean;
  readonly ownership: "exclusive-directory";
  readonly processCrashRecovery: true;
  readonly powerLossGuarantee: "filesystem-dependent" | "unsupported";
  readonly synchronizationProtocol: "file-and-directory-sync" | "file-sync-only";
}

interface MutableMetrics {
  reads: number;
  writes: number;
  deletes: number;
  lists: number;
  bytesRead: number;
  bytesWritten: number;
  synchronizationWaitMs: number;
  cleanupFailures: number;
  fileSyncs: number;
  directorySyncs: number;
}

function nodeErrorCode(error: unknown): string | undefined {
  return error && typeof error == "object" && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (nodeErrorCode(error) == "ENOENT") return false;
    throw error;
  }
}

async function writeAll(handle: FileHandle, bytes: Uint8Array, position = 0): Promise<void> {
  let offset = 0;

  while (offset < bytes.byteLength) {
    const result = await handle.write(bytes, offset, bytes.byteLength - offset, position + offset);

    if (result.bytesWritten <= 0)
      throw new StorageError("Disk write made no progress", "UNAVAILABLE");

    offset += result.bytesWritten;
  }
}

async function syncAndClose(
  handle: FileHandle,
  context: string,
  onSync: () => void,
): Promise<void> {
  let syncFailure: unknown;

  try {
    onSync();
    await handle.sync();
  } catch (error) {
    syncFailure = error;
  }

  try {
    await handle.close();
  } catch (closeFailure) {
    if (syncFailure != null)
      throw new AggregateError(
        [syncFailure, closeFailure],
        `${context} sync and close both failed`,
      );

    throw closeFailure;
  }

  if (syncFailure != null) throw syncFailure;
}

export class AsyncDiskStorageDriver implements StorageDriver {
  public readonly capabilities = Object.freeze({
    boundedReads: true,
    costProfile: "disk" as const,
    authenticatedRanges: true,
  });
  private static readonly activeDirectories = new Set<string>();

  private readonly entries = new Map<string, StoredMetadata>();
  private readonly ownership: DirectoryOwnership;
  private readonly metrics: MutableMetrics = {
    reads: 0,
    writes: 0,
    deletes: 0,
    lists: 0,
    bytesRead: 0,
    bytesWritten: 0,
    synchronizationWaitMs: 0,
    cleanupFailures: 0,
    fileSyncs: 0,
    directorySyncs: 0,
  };

  private readonly durableDirectories = new Set<string>();
  private metadataBytes = 0;
  private queuedOperations = 0;
  private queuedBytes = 0;

  private operationTail: Promise<void> = Promise.resolve();
  private journal!: FileHandle;
  private journalBytes = 0;
  private sequence = 0;
  private directorySync = true;
  private closed = false;
  private closing = false;
  private resourcesClosed = false;
  private closePromise?: Promise<void>;
  private poisoned = false;

  private constructor(
    private readonly root: string,
    private readonly registryKey: string,
    private readonly options: Required<
      Pick<AsyncDiskStorageOptions, "maxKeyBytes" | "maxObjectBytes" | "maxJournalBytes">
    > &
      AsyncDiskStorageOptions & { readonly ownershipRecovery: NormalizedOwnershipRecovery },
  ) {
    this.ownership = new DirectoryOwnership(root, options.ownershipRecovery);
  }

  public static async open(options: AsyncDiskStorageOptions): Promise<AsyncDiskStorageDriver> {
    if (!options || typeof options.directory != "string" || options.directory.trim() == "")
      throw new TypeError("A storage directory is required");

    const maxKeyBytes = options.maxKeyBytes ?? MAX_KEY_BYTES;
    const maxObjectBytes = options.maxObjectBytes ?? MAX_OBJECT_BYTES;
    const maxJournalBytes = options.maxJournalBytes ?? MAX_JOURNAL_BYTES;

    const ownershipRecovery = normalizeOwnershipRecovery(options.ownershipRecovery);

    if (!Number.isSafeInteger(maxKeyBytes) || maxKeyBytes < 64 || maxKeyBytes > 64 * 1024)
      throw new RangeError("Invalid maximum storage key size");

    if (
      !Number.isSafeInteger(maxObjectBytes) ||
      maxObjectBytes < 0 ||
      maxObjectBytes > MAX_JOURNAL_BYTES
    )
      throw new RangeError("Invalid maximum object size");

    if (!Number.isSafeInteger(maxJournalBytes) || maxJournalBytes < 1024 * 1024)
      throw new RangeError("Invalid maximum journal size");

    for (const value of [
      options.maxMetadataBytes,
      options.maxQueuedOperations,
      options.maxQueuedBytes,
    ])
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1))
        throw new RangeError("Invalid storage resource limit");

    options = {
      ...options,
      ownershipRecovery: options.ownershipRecovery && { ...options.ownershipRecovery },
    };

    const requested = resolve(options.directory);

    let directorySync = true;
    let directorySyncs = 0;

    await this.ensureDirectory(requested, async (directory) => {
      try {
        directorySyncs++;
        await this.syncDirectoryStatic(directory);
      } catch (error) {
        if (this.unsupportedDirectorySync(error)) directorySync = false;
        else throw error;
      }
    });

    const root = await realpath(requested);
    const registryKey = process.platform == "win32" ? root.toLocaleLowerCase("en-US") : root;

    if (this.activeDirectories.has(registryKey))
      throw new StorageError(
        "Storage directory is already owned by this process",
        "OWNERSHIP_CONFLICT",
      );

    this.activeDirectories.add(registryKey);

    const driver = new AsyncDiskStorageDriver(root, registryKey, {
      ...options,
      directory: root,
      maxKeyBytes,
      maxObjectBytes,
      maxJournalBytes,
      ownershipRecovery,
    });

    driver.directorySync = directorySync;
    driver.metrics.directorySyncs = directorySyncs;

    try {
      await driver.initialize();
      registerBuiltInStorageDriver(driver, "disk");
      return driver;
    } catch (cause) {
      try {
        await driver.cleanupFailedOpen();
      } catch (cleanupCause) {
        if (!driver.ownership.isOwned) this.activeDirectories.delete(registryKey);
        throw new AggregateError(
          [cause, cleanupCause],
          "Storage initialization and ownership cleanup both failed",
        );
      }
      if (!driver.ownership.isOwned) this.activeDirectories.delete(registryKey);
      throw cause;
    }
  }

  public static async recoverAbandonedOwnership(options: RecoverOwnershipOptions): Promise<void> {
    validateManualRecoveryConfirmation(options.confirmation);

    const root = await realpath(resolve(options.directory));
    const registryKey = process.platform == "win32" ? root.toLocaleLowerCase("en-US") : root;

    if (this.activeDirectories.has(registryKey))
      throw new StorageError("Cannot recover ownership held by this process", "OWNERSHIP_CONFLICT");

    await verifyStableDirectory(root, true);
    await manuallyRecoverOwnership(root);
  }

  public get durability(): DiskDurabilityCapabilities {
    return {
      fileDataSync: true,
      directoryEntrySync: this.directorySync,
      ownership: "exclusive-directory",
      processCrashRecovery: true,
      powerLossGuarantee: this.directorySync ? "filesystem-dependent" : "unsupported",
      synchronizationProtocol: this.directorySync ? "file-and-directory-sync" : "file-sync-only",
    };
  }

  public getMetrics(): Readonly<StorageDriverMetrics> {
    return { ...this.metrics };
  }

  private async initialize(): Promise<void> {
    await verifyStableDirectory(this.root);
    await this.ownership.acquire();
    if (!(await verifyStableDirectory(this.root))) {
      await createStableDirectoryMarker(this.root);
      await this.syncDirectory(this.root);
    }
    await this.createDirectory(join(this.root, OBJECTS_DIRECTORY), { operation: "initialize" });
    await this.syncDirectory(this.root);

    if (this.options.requireDirectorySync && !this.directorySync)
      throw new StorageError(
        "Directory synchronization is unsupported on this filesystem",
        "UNAVAILABLE",
      );

    await this.recoverJournalRotation();

    const journalPath = join(this.root, JOURNAL_FILE);

    if (!(await exists(journalPath))) {
      const created = await open(journalPath, "wx", 0o600);

      await syncAndClose(created, "New storage journal", () => this.metrics.fileSyncs++);
      await this.syncDirectory(this.root);
    }

    const input = await open(journalPath, "r");
    let decoded: Awaited<ReturnType<typeof replayJournal>>;

    try {
      decoded = await replayJournal(input, this.options.maxJournalBytes, (frame) => {
        this.validateKey(frame.key);
        this.sequence = frame.sequence;

        if (frame.op == "put")
          this.setEntry(frame.key, {
            version: frame.version,
            createdAt: frame.createdAt,
            size: frame.size,
            digest: frame.digest,
          });
        else this.deleteEntry(frame.key);
      });
    } finally {
      await input.close();
    }

    if (decoded.incompleteTail) {
      await truncate(journalPath, decoded.validBytes);
      const repaired = await open(journalPath, "r+");
      await syncAndClose(repaired, "Repaired storage journal", () => this.metrics.fileSyncs++);
    }

    this.journalBytes = decoded.validBytes;
    this.journal = await open(journalPath, "r+");

    await this.assertCurrentObjectsExist();
    await this.cleanupPhysicalObjects();
  }

  private setEntry(key: string, value: StoredMetadata): void {
    const size = this.entries.has(key) ? 0 : key.length * 2 + 256;

    if (this.metadataBytes + size > (this.options.maxMetadataBytes ?? 64 * 1024 * 1024))
      throw new StorageError("Resident storage metadata limit exceeded", "RESOURCE_LIMIT");

    this.metadataBytes += size;
    this.entries.set(key, value);
  }

  private deleteEntry(key: string): void {
    if (this.entries.delete(key)) this.metadataBytes -= key.length * 2 + 256;
  }

  private validateKey(key: string): void {
    assertStorageKey(key);

    if (Buffer.byteLength(key, "utf8") > this.options.maxKeyBytes)
      throw new StorageError("Storage key exceeds configured byte limit", "INVALID_KEY");
  }

  private assertUsable(): void {
    if (this.closed || this.closing) throw new StorageError("Storage driver is closed", "CLOSED");

    if (this.poisoned)
      throw new StorageError(
        "Storage outcome is unknown; close and reopen before continuing",
        "OUTCOME_UNKNOWN",
      );
  }

  private async exclusive<T>(
    operation: () => Promise<T>,
    capture?: () => (() => void) | void,
  ): Promise<T> {
    this.assertUsable();

    if (this.queuedOperations >= (this.options.maxQueuedOperations ?? 256))
      throw new StorageError("Storage operation admission limit exceeded", "RESOURCE_LIMIT");

    const releaseCapture = capture?.();
    this.queuedOperations++;

    const before = performance.now();
    const previous = this.operationTail;

    let release!: () => void;

    this.operationTail = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;
    this.metrics.synchronizationWaitMs += performance.now() - before;

    try {
      this.assertUsable();
      return await operation();
    } finally {
      this.queuedOperations--;
      releaseCapture?.();
      release();
    }
  }

  private readonly countReadBytes = (bytes: number): void => {
    this.metrics.bytesRead += bytes;
  };

  public get(
    key: string,
    options: { readonly signal?: AbortSignal; readonly maxBytes?: number } = {},
  ): Promise<StorageObject | null> {
    options = { ...options };
    return this.exclusive(async () => {
      this.validateKey(key);

      options.signal?.throwIfAborted();
      this.metrics.reads++;

      const metadata = this.entries.get(key);

      if (!metadata) return null;

      if (
        options.maxBytes !== undefined &&
        (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 0)
      )
        throw new RangeError("Invalid read byte limit");

      if (
        metadata.size >
        Math.min(options.maxBytes ?? this.options.maxObjectBytes, this.options.maxObjectBytes)
      )
        throw new StorageError("Storage read exceeds byte limit", "RESOURCE_LIMIT");

      const path = this.objectPath(key, metadata.version);

      let handle;

      try {
        handle = await open(
          path,
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
        );
      } catch (cause) {
        if (["ENOENT", "ELOOP", "EISDIR", "ENXIO"].includes(nodeErrorCode(cause) ?? ""))
          throw new StorageError(`Missing or unsafe physical object for key ${key}`, "CORRUPTION", {
            cause,
          });
        throw cause;
      }

      try {
        const before = this.metrics.bytesRead;
        const data = await readPhysicalObject(
          handle,
          key,
          metadata,
          Math.min(options.maxBytes ?? this.options.maxObjectBytes, this.options.maxObjectBytes),
          options.signal,
          path,
          process.platform !== "win32" && !!constants.O_NOFOLLOW,
          this.countReadBytes,
        );

        return Object.defineProperty({ data, version: metadata.version }, "physicalBytesRead", {
          value: this.metrics.bytesRead - before,
        });
      } finally {
        await handle.close();
      }
    });
  }

  public getRange(
    key: string,
    range: StorageRange,
    options: StorageRangeReadOptions,
  ): Promise<StorageRangeObject | null> {
    ({ range, options } = captureStorageRange(range, options));
    return this.exclusive(async () => {
      this.validateKey(key);

      options.signal?.throwIfAborted();
      this.metrics.reads++;

      const metadata = this.entries.get(key);

      if (!metadata) return null;
      if (options.expectedVersion !== undefined && options.expectedVersion !== metadata.version)
        throw new StorageError("Storage range version mismatch", "CORRUPTION");

      const path = this.objectPath(key, metadata.version);

      const before = this.metrics.bytesRead;

      let handle: FileHandle;

      try {
        handle = await open(
          path,
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
        );
      } catch (cause) {
        throw new StorageError("Missing or unsafe physical range object", "CORRUPTION", { cause });
      }
      try {
        const data = await readPhysicalObject(
          handle,
          key,
          metadata,
          Math.min(options.maxBytes ?? this.options.maxObjectBytes, this.options.maxObjectBytes),
          options.signal,
          path,
          process.platform !== "win32" && !!constants.O_NOFOLLOW,
          this.countReadBytes,
          { range, options },
        );

        return {
          data,
          version: metadata.version,
          offset: range.offset,
          objectSize: metadata.size,
          physicalBytesRead: this.metrics.bytesRead - before,
        };
      } finally {
        await handle.close();
      }
    });
  }

  public put(key: string, data: Uint8Array, options: WriteOptions): Promise<WriteResult> {
    return this.exclusive(
      async () => {
        this.validateKey(key);

        assertStorageData(data);

        if (data.byteLength > this.options.maxObjectBytes)
          throw new StorageError("Storage object exceeds configured byte limit", "RESOURCE_LIMIT");

        const current = this.entries.get(key);

        if (
          options.condition.type == "if-absent"
            ? current != null
            : current == null || current.version != options.condition.version
        )
          return { success: false, reason: "conflict" };

        if (
          !this.entries.has(key) &&
          this.metadataBytes + key.length * 2 + 256 >
            (this.options.maxMetadataBytes ?? 64 * 1024 * 1024)
        )
          throw new StorageError("Resident storage metadata limit exceeded", "RESOURCE_LIMIT");

        this.metrics.writes++;

        const metadata: StoredMetadata = {
          version: randomUUID(),
          createdAt: Date.now(),
          size: data.byteLength,
          digest: sha256(data),
        };

        const physical = encodePhysicalObject(key, metadata, data);
        const finalPath = this.objectPath(key, metadata.version);
        const parent = dirname(finalPath);

        await this.createDirectory(parent, { operation: "put", key });

        const temporary = join(parent, `.${metadata.version}.${randomUUID()}.tmp`);

        let published = false;

        try {
          const handle = await open(temporary, "wx", 0o600);

          try {
            await writeAll(handle, physical);
            await this.syncFile(handle);
          } finally {
            await handle.close();
          }

          await this.fault("after-object-sync", { operation: "put", key });
          await rename(temporary, finalPath);

          published = true;

          await this.fault("after-object-publish", { operation: "put", key });
          await this.syncDirectory(parent);
          await this.fault("after-object-directory-sync", { operation: "put", key });

          const frame: JournalPayload = {
            format: 1,
            sequence: this.sequence + 1,
            op: "put",
            key,
            version: metadata.version,
            createdAt: metadata.createdAt,
            size: metadata.size,
            digest: metadata.digest,
          };

          await this.append(frame);

          this.setEntry(key, metadata);
          this.sequence = frame.sequence;
          this.metrics.bytesWritten += physical.byteLength;

          if (current) await this.removeObsolete(this.objectPath(key, current.version));

          return { success: true, version: metadata.version };
        } catch (error) {
          if (!published) await this.removeObsolete(temporary);
          throw error;
        }
      },
      () => {
        this.validateKey(key);
        data = storageDataView(data);

        if (data.byteLength > this.options.maxObjectBytes)
          throw new StorageError("Storage object exceeds configured byte limit", "RESOURCE_LIMIT");

        options = { condition: captureWriteCondition(options?.condition) };

        const size = data.byteLength;

        if (this.queuedBytes + size > (this.options.maxQueuedBytes ?? 256 * 1024 * 1024))
          throw new StorageError("Queued storage byte limit exceeded", "RESOURCE_LIMIT");

        data = new Uint8Array(data);
        this.queuedBytes += size;

        return () => {
          this.queuedBytes -= size;
        };
      },
    );
  }

  public delete(key: string, options: DeleteOptions): Promise<DeleteResult> {
    return this.exclusive(
      async () => {
        this.validateKey(key);

        const current = this.entries.get(key);

        if (options.condition.type == "if-absent")
          return current ? { success: false, reason: "conflict" } : { success: true };

        if (!current || current.version != options.condition.version)
          return { success: false, reason: "conflict" };

        this.metrics.deletes++;

        const frame: JournalPayload = {
          format: 1,
          sequence: this.sequence + 1,
          op: "delete",
          key,
        };

        await this.append(frame);

        this.deleteEntry(key);
        this.sequence = frame.sequence;

        await this.removeObsolete(this.objectPath(key, current.version));

        return { success: true };
      },
      () => {
        options = { condition: captureWriteCondition(options?.condition) };
      },
    );
  }

  public verifyExclusiveOwnership(): Promise<void> {
    return this.exclusive(() => this.ownership.verify());
  }

  public async *iterate(
    prefix: string,
    options: { readonly pageSize?: number; readonly signal?: AbortSignal } = {},
  ): AsyncIterable<StorageObjectInfo> {
    options = { ...options };

    if (typeof prefix != "string" || prefix.includes("\0"))
      throw new StorageError("Invalid storage prefix", "INVALID_KEY");

    const size = options.pageSize ?? 256;

    if (!Number.isSafeInteger(size) || size < 1 || size > 1000)
      throw new RangeError("Invalid listing page size");

    const iterator = this.entries.entries();

    let done = false;

    while (!done) {
      options.signal?.throwIfAborted();

      const page = await this.exclusive(async () => {
        const entries: StorageObjectInfo[] = [];

        let visited = 0;

        while (visited++ < size) {
          const next = iterator.next();

          if (next.done) {
            done = true;
            break;
          }

          const [key, value] = next.value;

          if (key.startsWith(prefix))
            entries.push({ key, version: value.version, createdAt: value.createdAt });
        }

        return entries;
      });

      for (const entry of page) {
        options.signal?.throwIfAborted();
        yield entry;
      }
    }
  }

  public list(prefix: string): Promise<readonly StorageObjectInfo[]> {
    return this.exclusive(async () => {
      if (
        typeof prefix != "string" ||
        prefix.includes("\0") ||
        Buffer.byteLength(prefix, "utf8") > this.options.maxKeyBytes
      )
        throw new StorageError("Invalid storage prefix", "INVALID_KEY");

      this.metrics.lists++;

      const result: StorageObjectInfo[] = [];

      for (const [key, value] of this.entries)
        if (key.startsWith(prefix)) {
          if (result.length >= 100_000)
            throw new StorageError("Listing limit exceeded; use iterate()", "RESOURCE_LIMIT");
          result.push({ key, version: value.version, createdAt: value.createdAt });
        }

      return result.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    });
  }

  private async append(frame: JournalPayload): Promise<void> {
    const encoded = encodeJournalFrame(frame);

    if (this.journalBytes + encoded.byteLength > this.options.maxJournalBytes)
      throw new StorageError(
        "Storage journal limit reached; compact before writing",
        "RESOURCE_LIMIT",
      );

    try {
      await writeAll(this.journal, encoded, this.journalBytes);
      await this.fault("after-journal-write", { operation: frame.op, key: frame.key });
      await this.syncFile(this.journal);
      await this.fault("after-journal-sync", { operation: frame.op, key: frame.key });

      this.journalBytes += encoded.byteLength;
      this.metrics.bytesWritten += encoded.byteLength;
    } catch (cause) {
      this.poisoned = true;
      throw new StorageError("Storage publication outcome is unknown", "OUTCOME_UNKNOWN", {
        cause,
      });
    }
  }

  public compact(): Promise<void> {
    return this.exclusive(async () => {
      try {
        const nextPath = join(this.root, NEXT_JOURNAL);
        const previousPath = join(this.root, PREVIOUS_JOURNAL);
        const currentPath = join(this.root, JOURNAL_FILE);

        await this.removeObsolete(nextPath);
        await this.removeObsolete(previousPath);

        const next = await open(nextPath, "wx", 0o600);

        let offset = 0;
        let sequence = 0;

        try {
          for (const [key, metadata] of this.entries) {
            const bytes = encodeJournalFrame({
              format: 1,
              sequence: ++sequence,
              op: "put",
              key,
              version: metadata.version,
              createdAt: metadata.createdAt,
              size: metadata.size,
              digest: metadata.digest,
            });

            if (offset + bytes.byteLength > this.options.maxJournalBytes)
              throw new StorageError(
                "Compacted journal exceeds configured limit",
                "RESOURCE_LIMIT",
              );

            await writeAll(next, bytes, offset);
            offset += bytes.byteLength;
          }

          await this.syncFile(next);
          await this.fault("after-compaction-sync", { operation: "compact" });
        } finally {
          await next.close();
        }

        await this.journal.close();

        await rename(currentPath, previousPath);
        await this.fault("after-previous-journal-rename", { operation: "compact" });
        await this.syncDirectory(this.root);
        await this.fault("after-previous-journal-sync", { operation: "compact" });
        await rename(nextPath, currentPath);
        await this.fault("after-current-journal-rename", { operation: "compact" });

        await this.syncDirectory(this.root);
        await this.fault("after-journal-rotation", { operation: "compact" });

        this.journal = await open(currentPath, "r+");
        this.journalBytes = offset;
        this.sequence = sequence;

        await this.removeObsolete(previousPath);
      } catch (cause) {
        this.poisoned = true;
        throw new StorageError("Journal compaction outcome is unknown", "OUTCOME_UNKNOWN", {
          cause,
        });
      }
    });
  }

  public close(): Promise<void> {
    if (!this.ownership.isOwned && this.closed) return Promise.resolve();
    if (this.closePromise) return this.closePromise;

    this.closing = true;
    const attempt = this.closeAttempt();
    this.closePromise = attempt;

    const clearAttempt = () => {
      if (this.closePromise == attempt) this.closePromise = undefined;
    };

    void attempt.then(clearAttempt, clearAttempt);

    return attempt;
  }

  private async closeAttempt(): Promise<void> {
    const failures: unknown[] = [];
    await this.operationTail;

    try {
      if (!this.resourcesClosed) {
        try {
          if (this.journal) await this.journal.close();
          this.resourcesClosed = true;
        } catch (error) {
          failures.push(error);
        }
      }

      if (failures.length == 0) {
        try {
          await this.ownership.release();
        } catch (error) {
          failures.push(error);
        }
      }
    } finally {
      this.closed = true;
      this.closing = false;

      if (!this.ownership.isOwned)
        AsyncDiskStorageDriver.activeDirectories.delete(this.registryKey);
    }

    if (failures.length == 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Storage shutdown encountered multiple failures");
  }

  private objectPath(key: string, version: string): string {
    const hash = sha256(new TextEncoder().encode(key));
    return join(this.root, OBJECTS_DIRECTORY, hash.slice(0, 2), `${hash}.${version}.obj`);
  }

  private async assertCurrentObjectsExist(): Promise<void> {
    for (const [key, metadata] of this.entries)
      try {
        await stat(this.objectPath(key, metadata.version));
      } catch (error) {
        if (nodeErrorCode(error) == "ENOENT")
          throw new StorageError(`Journal references a missing object: ${key}`, "CORRUPTION", {
            cause: error,
          });

        throw error;
      }
  }

  private async cleanupPhysicalObjects(): Promise<void> {
    const referenced = new Set<string>();

    for (const [key, metadata] of this.entries)
      referenced.add(this.objectPath(key, metadata.version));

    const walk = async (directory: string): Promise<void> => {
      let items;

      try {
        items = await opendir(directory);
      } catch (error) {
        if (nodeErrorCode(error) == "ENOENT") return;
        throw error;
      }

      for await (const item of items) {
        const path = join(directory, item.name);

        if (item.isDirectory()) await walk(path);
        else if (
          item.isFile() &&
          (item.name.endsWith(".tmp") || (item.name.endsWith(".obj") && !referenced.has(path)))
        )
          await this.removeObsolete(path);
      }
    };

    await walk(join(this.root, OBJECTS_DIRECTORY));
  }

  private async recoverJournalRotation(): Promise<void> {
    const current = join(this.root, JOURNAL_FILE);
    const previous = join(this.root, PREVIOUS_JOURNAL);
    const next = join(this.root, NEXT_JOURNAL);

    const hasCurrent = await exists(current);
    const hasPrevious = await exists(previous);
    const hasNext = await exists(next);

    if (!hasCurrent) {
      if (hasNext) await rename(next, current);
      else if (hasPrevious) await rename(previous, current);

      await this.syncDirectory(this.root);
    } else if (hasPrevious) {
      try {
        const input = await open(current, "r");

        try {
          const replay = await replayJournal(input, this.options.maxJournalBytes, () => {});
          if (replay.incompleteTail) throw new Error("Incomplete compacted journal");
        } finally {
          await input.close();
        }

        await this.removeObsolete(previous);
      } catch (cause) {
        throw new StorageError(
          "Cannot establish journal rotation outcome; refusing to restore stale journal",
          "CORRUPTION",
          { cause },
        );
      }
    }

    if ((await exists(current)) && (await exists(next))) await this.removeObsolete(next);
    if ((await exists(current)) && (await exists(previous))) await this.removeObsolete(previous);

    await this.syncDirectory(this.root);
  }

  private async fault(point: DiskFaultPoint, context: DiskFaultContext): Promise<void> {
    await this.options.faultInjector?.(point, context);
  }

  private async removeObsolete(path: string): Promise<void> {
    try {
      await rm(path, { force: true });
    } catch {
      this.metrics.cleanupFailures++;
    }
  }

  private async syncFile(handle: FileHandle): Promise<void> {
    this.metrics.fileSyncs++;
    await handle.sync();
  }

  private async syncDirectory(directory: string): Promise<void> {
    if (!this.directorySync) return;

    try {
      this.metrics.directorySyncs++;
      await AsyncDiskStorageDriver.syncDirectoryStatic(directory);
    } catch (error) {
      if (
        AsyncDiskStorageDriver.unsupportedDirectorySync(error) &&
        !this.options.requireDirectorySync
      )
        this.directorySync = false;
      else throw error;
    }
  }

  private static unsupportedDirectorySync(error: unknown): boolean {
    const code = nodeErrorCode(error);
    return (
      code == "EINVAL" ||
      code == "ENOTSUP" ||
      (process.platform == "win32" && (code == "EISDIR" || code == "EPERM" || code == "EBADF"))
    );
  }

  private static async ensureDirectory(
    directory: string,
    sync: (parent: string) => Promise<void>,
    created?: () => Promise<void>,
  ): Promise<void> {
    try {
      await mkdir(directory, { mode: 0o700 });
    } catch (error) {
      if (nodeErrorCode(error) == "ENOENT") {
        await this.ensureDirectory(dirname(directory), sync, created);

        await mkdir(directory, { mode: 0o700 });
      } else if (nodeErrorCode(error) == "EEXIST") {
        if (!(await stat(directory)).isDirectory()) throw error;

        await sync(dirname(directory));

        return;
      } else throw error;
    }

    await created?.();
    await sync(dirname(directory));
  }

  private async createDirectory(directory: string, context: DiskFaultContext): Promise<void> {
    if (this.durableDirectories.has(directory)) return;

    await AsyncDiskStorageDriver.ensureDirectory(
      directory,
      async (parent) => {
        await this.syncDirectory(parent);
        await this.fault("after-directory-sync", context);
      },
      () => this.fault("after-directory-create", context),
    );

    this.durableDirectories.add(directory);
  }

  private static async syncDirectoryStatic(directory: string): Promise<void> {
    const handle = await open(directory, "r");

    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  private async cleanupFailedOpen(): Promise<void> {
    const failures: unknown[] = [];

    try {
      if (this.journal) await this.journal.close();
    } catch (error) {
      failures.push(error);
    }

    if (failures.length == 0) {
      try {
        await this.ownership.release();
      } catch (error) {
        failures.push(error);
      }
    }

    if (failures.length == 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Failed storage initialization cleanup");
  }
}
