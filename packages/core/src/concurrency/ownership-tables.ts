import { BPlusTreeNodeCache } from "../indexes/bptree/bptree-node-cache.js";
import { ResourceScope } from "../resources/resource-manager.js";
import type { StorageDriver } from "@duraxis/storage";
import { BPlusTree } from "../indexes/bptree/bptree.js";
import { BPlusTreeNodeStore } from "../indexes/bptree/bptree-node-store.js";
import { StorageKeyManager } from "../security/storage-key-manager.js";
import { PrimaryKeyCodec, type PrimaryKeyValue } from "../generation/primary-key.js";

export interface OwnershipLock {
  readonly ownerId: string;
  readonly fencingToken: string;
}

export interface OwnershipLease extends OwnershipLock {
  readonly lockCount: number;
  readonly outcome?: "committed" | "aborted";
  readonly priority: string;
  readonly expiresAt: number;
  readonly state: "active" | "revoked";
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sequence = /^[1-9][0-9]{0,77}$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function validate(value: unknown, lease: boolean): asserts value is OwnershipLock | OwnershipLease {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid ownership entry");

  const record = value as Record<string, unknown>;

  const fields = Object.keys(record)
    .filter((key) => !(lease && (key === "outcome" || key === "lockCount")))
    .sort()
    .join(",");

  if (
    (lease || Object.hasOwn(record, "lockCount")) &&
    (!lease || !Number.isSafeInteger(record.lockCount) || (record.lockCount as number) < 0)
  )
    throw new Error("Invalid lease lock count");

  if (
    (record.state === "revoked" || Object.hasOwn(record, "outcome")) &&
    (!lease ||
      record.state !== "revoked" ||
      (record.outcome !== "committed" && record.outcome !== "aborted"))
  )
    throw new Error("Invalid lease outcome");

  if (
    fields !== (lease ? "expiresAt,fencingToken,ownerId,priority,state" : "fencingToken,ownerId") ||
    typeof record.ownerId !== "string" ||
    !uuid.test(record.ownerId) ||
    typeof record.fencingToken !== "string" ||
    !sequence.test(record.fencingToken)
  )
    throw new Error("Invalid ownership identity");

  if (
    lease &&
    (typeof record.priority !== "string" ||
      !sequence.test(record.priority) ||
      record.priority !== record.fencingToken ||
      typeof record.expiresAt !== "number" ||
      !Number.isSafeInteger(record.expiresAt) ||
      record.expiresAt < 0 ||
      !["active", "revoked"].includes(record.state as string))
  )
    throw new Error("Invalid transaction lease");
}

function encodeOwnership(value: OwnershipLock | OwnershipLease, lease: boolean): Uint8Array {
  return encoder.encode(
    JSON.stringify({
      ...value,
      identity: lease ? "duraxis.stable.lease" : "duraxis.stable.lock",
      format: 1,
    }),
  );
}

function decodeOwnership(bytes: Uint8Array, lease: boolean): unknown {
  const { identity, format, ...value } = JSON.parse(decoder.decode(bytes));

  if (
    !identity ||
    !format ||
    format !== 1 ||
    identity !== (lease ? "duraxis.stable.lease" : "duraxis.stable.lock")
  )
    throw new Error("Unsupported ownership record format");

  return value;
}

export class OwnershipTables {
  private readonly tree: BPlusTree;
  private readonly cache: BPlusTreeNodeCache;

  public constructor(
    storage: StorageDriver,
    private readonly keys = new StorageKeyManager(),
    resources?: ResourceScope,
  ) {
    this.cache = new BPlusTreeNodeCache(
      new BPlusTreeNodeStore(storage, keys),
      256,
      4 * 1024 * 1024,
      resources,
    );

    this.tree = new BPlusTree(this.cache);
  }

  public resource(collection: string, id: PrimaryKeyValue): string {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(collection))
      throw new Error("Invalid lock collection");

    const type = id instanceof Date ? "date" : typeof id === "number" ? "number" : "string";

    return `${collection}/${PrimaryKeyCodec.encode(type, id)}`;
  }

  private key(resource: string, lease: boolean): Uint8Array {
    if (lease) {
      if (!uuid.test(resource)) throw new Error("Invalid lease owner");
    } else {
      const slash = resource.indexOf("/");
      const encoded = resource.slice(slash + 1);

      const type =
        encoded[0] === "s"
          ? "string"
          : encoded[0] === "n"
            ? "number"
            : encoded[0] === "d"
              ? "date"
              : undefined;

      if (
        !type ||
        this.resource(resource.slice(0, slash), PrimaryKeyCodec.decode(type, encoded)) !== resource
      )
        throw new Error("Invalid lock resource");
    }

    return encoder.encode(resource);
  }

  private root(root: string | null): void {
    if (root !== null) this.keys.validateIndexNodeKey(root);
  }

  public async lock(root: string | null, resource: string): Promise<OwnershipLock | null> {
    this.root(root);

    const bytes = await this.tree.get(root, this.key(resource, false));

    if (!bytes) return null;
    if (bytes.byteLength > 1024) throw new Error("Oversized lock entry");

    const result: unknown = decodeOwnership(bytes, false);

    validate(result, false);

    return result;
  }

  public async lease(root: string | null, owner: string): Promise<OwnershipLease | null> {
    this.root(root);

    const bytes = await this.tree.get(root, this.key(owner, true));
    if (!bytes) return null;

    if (bytes.byteLength > 1024) throw new Error("Oversized lease entry");

    const result: unknown = decodeOwnership(bytes, true);

    validate(result, true);

    if (result.ownerId !== owner) throw new Error("Lease owner mismatch");

    return result as OwnershipLease;
  }

  public async putLock(
    root: string | null,
    resource: string,
    value: OwnershipLock,
  ): Promise<string | null> {
    this.root(root);

    validate(value, false);

    return this.tree.batch(root, [
      { type: "put", key: this.key(resource, false), value: encodeOwnership(value, false) },
    ]);
  }

  public async putLease(root: string | null, value: OwnershipLease): Promise<string | null> {
    this.root(root);

    validate(value, true);

    return this.tree.batch(root, [
      {
        type: "put",
        key: this.key(value.ownerId, true),
        value: encodeOwnership(value, true),
      },
    ]);
  }

  public async putLocks(
    root: string | null,
    resources: readonly string[],
    value: OwnershipLock,
  ): Promise<string | null> {
    this.root(root);

    validate(value, false);

    const bytes = encodeOwnership(value, false);

    return this.tree.batch(
      root,
      resources.map((resource) => ({ type: "put", key: this.key(resource, false), value: bytes })),
    );
  }

  public async putLeases(
    root: string | null,
    leases: readonly OwnershipLease[],
  ): Promise<string | null> {
    this.root(root);

    return this.tree.batch(
      root,
      leases.map((value) => {
        validate(value, true);
        return {
          type: "put",
          key: this.key(value.ownerId, true),
          value: encodeOwnership(value, true),
        };
      }),
    );
  }

  public async hasActiveLease(root: string | null, exceptOwner?: string): Promise<boolean> {
    this.root(root);

    let count = 0;

    for await (const entry of this.tree.scan(root)) {
      if (++count > 10000) throw new Error("Ownership maintenance scan limit exceeded");
      if (entry.value.byteLength > 1024) throw new Error("Oversized lease entry");

      const value: unknown = decodeOwnership(entry.value, true);

      validate(value, true);

      if (
        (value as OwnershipLease).state === "active" &&
        (value as OwnershipLease).ownerId !== exceptOwner
      )
        return true;
    }

    return false;
  }

  public async entries(
    root: string | null,
    lease: boolean,
    limit: number,
    after?: string,
  ): Promise<readonly { key: string; value: OwnershipLock | OwnershipLease }[]> {
    this.root(root);

    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 512)
      throw new Error("Invalid ownership cleanup limit");

    const entries: { key: string; value: OwnershipLock | OwnershipLease }[] = [];

    for await (const entry of this.tree.scan(root, {
      limit,
      ...(after === undefined ? {} : { gt: this.key(after, lease) }),
    })) {
      if (entry.value.byteLength > 1024) throw new Error("Oversized ownership entry");

      const key = decoder.decode(entry.key);

      this.key(key, lease);

      const value: unknown = decodeOwnership(entry.value, lease);

      validate(value, lease);

      if (lease && value.ownerId !== key) throw new Error("Lease owner mismatch");

      entries.push({ key, value });
    }

    return entries;
  }

  public async removeLocks(
    root: string | null,
    resources: readonly string[],
  ): Promise<string | null> {
    this.root(root);

    return this.tree.batch(
      root,
      resources.map((resource) => ({ type: "delete", key: this.key(resource, false) })),
    );
  }

  public async removeLeases(
    root: string | null,
    owners: readonly string[],
  ): Promise<string | null> {
    this.root(root);

    return this.tree.batch(
      root,
      owners.map((owner) => ({ type: "delete", key: this.key(owner, true) })),
    );
  }

  public dispose(): void {
    this.cache.dispose();
  }
}
