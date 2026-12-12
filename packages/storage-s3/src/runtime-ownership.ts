import { randomUUID } from "node:crypto";
import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { StorageError } from "@duraxis/storage";
import { isConditionalConflict, isMissingKey, mapS3Error } from "./s3-error.mapper.js";
import {
  decodeObject,
  encodeObject,
  HEADER_BYTES,
  requireVersion,
  isVersion,
} from "./s3-object.codec.js";

export const OWNED_PREFIX = "__duraxis_stable_v1/";

export interface OwnershipInspection {
  readonly state: "active" | "released" | "shared";
  readonly namespace: string;
  readonly version: string;
}

export class RuntimeOwnership {
  #claim?: Promise<void>;
  #version?: string;
  #uncertain = false;

  public constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
    private readonly key: string,
    private readonly timeoutMs: number,
    private readonly originalPrefix: string,
    private readonly shared: boolean,
    private readonly readOnly: boolean,
  ) {}

  public acquire(): Promise<void> {
    return (this.#claim ??= this.admitNamespace().catch((error) => {
      throw mapS3Error(error);
    }));
  }

  public retain(): void {
    this.#uncertain = true;
  }

  public async release(): Promise<void> {
    if (this.shared || this.readOnly || !this.#version || this.#uncertain) return;

    if (!(await this.write("released", this.#version)))
      throw new StorageError("S3 runtime ownership changed; claim retained", "OWNERSHIP_CONFLICT");

    this.#version = undefined;
  }

  public async inspect(parent?: AbortSignal): Promise<OwnershipInspection | null> {
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;

    signal.throwIfAborted();

    let response;

    try {
      response = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: this.key }),
        { abortSignal: signal },
      );
    } catch (error) {
      if (!isMissingKey(error)) throw error;
    }

    if (response) {
      const body = response.Body;

      const destroy = () => {
        if (body && "destroy" in body && typeof body.destroy === "function") body.destroy();
      };

      signal.addEventListener("abort", destroy, { once: true });

      try {
        if (!body || !(Symbol.asyncIterator in body))
          throw new StorageError("Invalid S3 ownership body", "CORRUPTION");

        let bytes = 0;

        const chunks: Uint8Array[] = [];

        for await (const chunk of body as AsyncIterable<Uint8Array>) {
          signal.throwIfAborted();

          if (!(chunk instanceof Uint8Array))
            throw new StorageError("Invalid S3 ownership body chunk", "CORRUPTION");

          bytes += chunk.byteLength;

          if (bytes > HEADER_BYTES + 512 || chunks.length >= 128)
            throw new StorageError("S3 ownership body exceeds limit", "CORRUPTION");

          chunks.push(chunk);
        }

        signal.throwIfAborted();

        let record;

        try {
          record = JSON.parse(
            Buffer.from(
              decodeObject(Buffer.concat(chunks, bytes), `${this.bucket}/${this.key}`, "live"),
            ).toString(),
          );
        } catch (cause) {
          throw new StorageError("Invalid S3 ownership record", "CORRUPTION", { cause });
        }

        if (
          !record ||
          typeof record !== "object" ||
          Array.isArray(record) ||
          record.identity !== "duraxis.stable.s3-owner" ||
          record.format !== 1 ||
          Object.keys(record).sort().join() !== "format,identity,nonce,state" ||
          !["active", "released", "shared"].includes(record.state) ||
          typeof record.nonce !== "string" ||
          !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
            record.nonce,
          )
        )
          throw new StorageError("Unsupported S3 ownership format", "CORRUPTION");

        return {
          state: record.state,
          namespace: this.originalPrefix,
          version: requireVersion(response.ETag),
        };
      } finally {
        signal.removeEventListener("abort", destroy);

        destroy();
      }
    }

    return null;
  }

  public async recover(
    expectedVersion: string,
    confirmOffline: boolean,
    signal?: AbortSignal,
  ): Promise<void> {
    if (confirmOffline !== true || !isVersion(expectedVersion))
      throw new StorageError(
        "Recovery requires offline isolation confirmation and the inspected ETag",
        "OWNERSHIP_CONFLICT",
      );

    if (this.#claim || this.shared)
      throw new StorageError(
        "Recovery requires a separate exclusive administrative runtime",
        "OWNERSHIP_CONFLICT",
      );

    const observed = await this.inspect(signal);

    if (!observed || observed.state === "shared" || observed.version !== expectedVersion)
      throw new StorageError(
        "Ownership missing, shared or changed; inspect again",
        "OWNERSHIP_CONFLICT",
      );

    signal?.throwIfAborted();

    if (!(await this.write("released", expectedVersion)))
      throw new StorageError(
        "Ownership changed during recovery; inspect again",
        "OWNERSHIP_CONFLICT",
      );
  }

  private async admitNamespace(attempt = 0): Promise<void> {
    const observed = await this.inspect();

    let previous: string | undefined;

    if (observed) {
      if (this.readOnly) return;

      if (this.shared && observed.state === "shared") return;

      if (observed.state !== "released")
        throw new StorageError(
          "S3 namespace already owned or interrupted; offline recovery required",
          "OWNERSHIP_CONFLICT",
        );

      previous = observed.version;
    } else {
      if (this.readOnly)
        throw new StorageError(
          "Read-only recovery requires an initialized stable V1 namespace",
          "CORRUPTION",
        );

      if (!(await this.requireFreshNamespace(AbortSignal.timeout(this.timeoutMs)))) {
        if (attempt === 0) return this.admitNamespace(1);

        throw new StorageError("Incompatible or unmarked stable namespace", "CORRUPTION");
      }
    }

    const version = await this.write(this.shared ? "shared" : "active", previous);

    if (!version) {
      if (this.shared && attempt === 0) return this.admitNamespace(1);

      throw new StorageError("S3 namespace ownership conflict", "OWNERSHIP_CONFLICT");
    }

    // A shared marker admits compatible runtimes; its version is never a process claim.
    // Only exclusive admission grants a claim that normal shutdown may release.
    if (!this.shared) this.#version = version;
  }

  public async validateNamespace(parent?: AbortSignal): Promise<void> {
    const root = this.key.slice(0, -"runtime".length);
    const old = `__duraxis_owned_v1/${Buffer.from(this.originalPrefix).toString("base64url") || "_"}/`;

    for (const prefix of new Set([this.originalPrefix, old, root])) {
      let token: string | undefined;

      for (let pages = 0; ; pages++) {
        parent?.throwIfAborted();

        if (pages >= 1000)
          throw new StorageError("Recovery namespace inventory limit exceeded", "RESOURCE_LIMIT");

        const page = await this.client.send(
          new ListObjectsV2Command({
            Bucket: this.bucket,
            Prefix: prefix,
            MaxKeys: 1000,
            ContinuationToken: token,
          }),
          {
            abortSignal: parent
              ? AbortSignal.any([parent, AbortSignal.timeout(this.timeoutMs)])
              : AbortSignal.timeout(this.timeoutMs),
          },
        );

        for (const entry of page.Contents ?? []) {
          if (!entry.Key?.startsWith(prefix))
            throw new StorageError("Invalid recovery inventory", "CORRUPTION");

          if (prefix === "" && entry.Key.startsWith(OWNED_PREFIX) && !entry.Key.startsWith(root))
            continue;

          if (entry.Key !== this.key && !entry.Key.startsWith(root + "data/"))
            throw new StorageError(
              "Incompatible namespace objects; reconstruction required",
              "CORRUPTION",
            );
        }

        if (!page.IsTruncated) break;

        if (!page.NextContinuationToken || page.NextContinuationToken === token)
          throw new StorageError("Invalid recovery inventory continuation", "CORRUPTION");

        token = page.NextContinuationToken;
      }
    }
  }

  private async requireFreshNamespace(signal: AbortSignal): Promise<boolean> {
    const currentRoot = this.key.slice(0, -"runtime".length);
    const oldRoot = `__duraxis_owned_v1/${Buffer.from(this.originalPrefix).toString("base64url") || "_"}/`;

    for (const prefix of new Set([this.originalPrefix, oldRoot, currentRoot])) {
      let token: string | undefined;

      for (let pages = 0; ; pages++) {
        if (pages >= 1000)
          throw new StorageError("Namespace admission inventory limit exceeded", "RESOURCE_LIMIT");

        const page = await this.client.send(
          new ListObjectsV2Command({
            Bucket: this.bucket,
            Prefix: prefix,
            MaxKeys: 1000,
            ContinuationToken: token,
          }),
          { abortSignal: signal },
        );

        if (prefix === currentRoot && (page.Contents?.length ?? 0) > 0) return false;

        for (const entry of page.Contents ?? []) {
          if (!entry.Key?.startsWith(prefix))
            throw new StorageError("Invalid namespace inventory", "CORRUPTION");

          if (
            prefix === "" &&
            entry.Key.startsWith(OWNED_PREFIX) &&
            !entry.Key.startsWith(currentRoot)
          )
            continue;

          throw new StorageError(
            "Incompatible or unmarked storage; stable V1 requires a fresh S3 namespace",
            "CORRUPTION",
          );
        }

        if (!page.IsTruncated) break;

        if (!page.NextContinuationToken || page.NextContinuationToken === token)
          throw new StorageError("Invalid namespace inventory continuation", "CORRUPTION");

        token = page.NextContinuationToken;
      }
    }

    return true;
  }

  private async write(
    state: "active" | "released" | "shared",
    version?: string,
  ): Promise<string | null> {
    const body = encodeObject(
      Buffer.from(
        JSON.stringify({
          identity: "duraxis.stable.s3-owner",
          format: 1,
          state,
          nonce: randomUUID(),
        }),
      ),
      `${this.bucket}/${this.key}`,
      "live",
    );

    try {
      const result = await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: this.key,
          Body: body,
          ContentType: "application/octet-stream",
          Metadata: {
            "duraxis-format": "1",
            "duraxis-state": "live",
            "duraxis-header": Buffer.from(body.subarray(0, HEADER_BYTES)).toString("base64"),
          },
          ...(version ? { IfMatch: version } : { IfNoneMatch: "*" }),
        }),
        { abortSignal: AbortSignal.timeout(this.timeoutMs) },
      );

      if (!isVersion(result.ETag))
        throw new StorageError("S3 ownership outcome lacks a usable ETag", "OUTCOME_UNKNOWN");

      return result.ETag;
    } catch (error) {
      if (isConditionalConflict(error) && !isMissingKey(error)) return null;

      const mapped = mapS3Error(error, true);
      if (mapped.code === "OUTCOME_UNKNOWN") this.retain();
      throw mapped;
    }
  }
}
