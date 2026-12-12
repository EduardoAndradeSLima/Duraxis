// Administrative safety bounds, deliberately not normal database configuration knobs.
export const RECOVERY_LIMITS = {
  maxInventoryObjects: 100_000,
  maxInventoryBytes: 32 * 1024 * 1024,
  maxConcurrentReads: 4,
  maxVerificationMs: 15 * 60 * 1000,
} as const;
export const MAX_BUFFER_BYTES = 64 * 1024 * 1024;

export type S3OwnershipMode = "exclusive" | "shared";

export interface S3StorageDriverOptions {
  readonly bucket: string;
  readonly ownership?: S3OwnershipMode;
  readonly recoveryReadOnly?: boolean;
  readonly prefix?: string;
  readonly maxObjectBytes?: number;
  readonly maxPendingOperations?: number;
  readonly requestTimeoutMs?: number;

  readonly client?: {
    readonly region?: string;
    readonly endpoint?: string;
    readonly forcePathStyle?: boolean;
    readonly credentials?: {
      readonly accessKeyId: string;
      readonly secretAccessKey: string;
      readonly sessionToken?: string;
    };
    readonly maxAttempts?: number;
  };
}

export function validateOptions(options: S3StorageDriverOptions): {
  prefix: string;
  ownership: S3OwnershipMode;
} {
  const bucket = options?.bucket;

  const ownership = resolveOwnership(options);

  if (options?.recoveryReadOnly !== undefined && typeof options.recoveryReadOnly !== "boolean")
    throw new TypeError("Invalid read-only recovery option");

  if (
    options?.requestTimeoutMs !== undefined &&
    (!Number.isSafeInteger(options.requestTimeoutMs) ||
      options.requestTimeoutMs < 1 ||
      options.requestTimeoutMs > 300000)
  )
    throw new RangeError("S3 request timeout must be between 1 and 300000 milliseconds");

  if (
    options?.maxObjectBytes !== undefined &&
    (!Number.isSafeInteger(options.maxObjectBytes) || options.maxObjectBytes < 1)
  )
    throw new RangeError("Invalid S3 object byte limit");

  if (
    options?.maxPendingOperations !== undefined &&
    (!Number.isSafeInteger(options.maxPendingOperations) || options.maxPendingOperations < 1)
  )
    throw new RangeError("Invalid S3 admission limit");

  if (
    typeof bucket != "string" ||
    bucket.length < 3 ||
    bucket.length > 63 ||
    !bucket.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) ||
    /^\d+\.\d+\.\d+\.\d+$/.test(bucket) ||
    /^(xn--|sthree-|amzn-s3-demo-)/.test(bucket) ||
    /(\.mrap|--x-s3|--ol-s3|--table-s3)$/.test(bucket)
  )
    throw new TypeError("Invalid S3 general-purpose bucket name");

  const prefix = options.prefix ?? "";
  if (
    typeof prefix != "string" ||
    prefix.includes("\0") ||
    (prefix.length > 0 && prefix.trim().length == 0) ||
    Buffer.from(prefix).toString("utf8") != prefix
  )
    throw new TypeError("Invalid S3 namespace prefix");

  const normalized = prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix;

  if (Buffer.byteLength(normalized) > 1023) throw new RangeError("S3 namespace prefix is too long");

  const client = options.client;

  if (client != null && typeof client != "object") throw new TypeError("Invalid S3 client options");

  if (
    client?.region != null &&
    (typeof client.region != "string" || !/^[a-z0-9-]+$/.test(client.region))
  )
    throw new TypeError("Invalid S3 region");

  if (client?.endpoint != null) {
    let endpoint: URL;

    try {
      endpoint = new URL(client.endpoint);
    } catch {
      throw new TypeError("Invalid S3 endpoint");
    }

    if (
      !["http:", "https:"].includes(endpoint.protocol) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash
    )
      throw new TypeError("Invalid S3 endpoint");
  }

  if (client?.forcePathStyle != null && typeof client.forcePathStyle != "boolean")
    throw new TypeError("Invalid S3 path style option");

  if (
    client?.maxAttempts != null &&
    (!Number.isSafeInteger(client.maxAttempts) || client.maxAttempts < 1 || client.maxAttempts > 10)
  )
    throw new RangeError("S3 read attempts must be between 1 and 10");

  if (client?.credentials != null) {
    for (const value of [client.credentials.accessKeyId, client.credentials.secretAccessKey])
      if (typeof value != "string" || value.trim().length == 0)
        throw new TypeError("Invalid explicit S3 credentials");

    if (
      client.credentials.sessionToken != null &&
      (typeof client.credentials.sessionToken != "string" ||
        !client.credentials.sessionToken.trim())
    )
      throw new TypeError("Invalid explicit S3 session token");
  }

  return { prefix: normalized, ownership };
}

function resolveOwnership(options: S3StorageDriverOptions): S3OwnershipMode {
  if (options?.ownership !== undefined && !["exclusive", "shared"].includes(options.ownership))
    throw new TypeError("Invalid S3 ownership mode");

  return options?.ownership ?? "shared";
}
