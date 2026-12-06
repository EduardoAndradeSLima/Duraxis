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
    return (this.#claim ??= this.claim().catch((error) => {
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

  private async claim(attempt = 0): Promise<void> {
    const signal = AbortSignal.timeout(this.timeoutMs);

    let response;

    try {
      response = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: this.key }),
        { abortSignal: signal },
      );
    } catch (error) {
      if (!isMissingKey(error)) throw error;
    }

    let previous: string | undefined;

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

          bytes += chunk.byteLength;

          if (bytes > HEADER_BYTES + 512 || chunks.length >= 128)
            throw new StorageError("S3 ownership body exceeds limit", "CORRUPTION");

          chunks.push(chunk);
        }

        signal.throwIfAborted();

        const record = JSON.parse(
          Buffer.from(
            decodeObject(Buffer.concat(chunks, bytes), `${this.bucket}/${this.key}`, "live"),
          ).toString(),
        );

        if (
          record.identity !== "duraxis.stable.s3-owner" ||
          record.format !== 1 ||
          Object.keys(record).sort().join() !== "format,identity,nonce,state" ||
          !["active", "released", "shared"].includes(record.state) ||
          typeof record.nonce !== "string" ||
          !/^[a-f0-9-]{36}$/.test(record.nonce)
        )
          throw new StorageError("Unsupported S3 ownership format", "CORRUPTION");

        if (this.readOnly) return;

        if (this.shared && record.state === "shared") return;

        if (record.state !== "released")
          throw new StorageError(
            "S3 namespace already owned or interrupted; offline recovery required",
            "OWNERSHIP_CONFLICT",
          );

        previous = requireVersion(response.ETag);
      } finally {
        signal.removeEventListener("abort", destroy);

        destroy();
      }
    } else {
      if (this.readOnly)
        throw new StorageError(
          "Read-only recovery requires an initialized stable V1 namespace",
          "CORRUPTION",
        );

      if (!(await this.requireFreshNamespace(signal))) {
        if (attempt === 0) return this.claim(1);
        throw new StorageError("Incompatible or unmarked stable namespace", "CORRUPTION");
      }
    }

    const version = await this.write(this.shared ? "shared" : "active", previous);

    if (!version) {
      if (this.shared && attempt === 0) return this.claim(1);
      throw new StorageError("S3 namespace ownership conflict", "OWNERSHIP_CONFLICT");
    }

    this.#version = version;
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

      this.retain();

      throw mapS3Error(error, true);
    }
  }
}
