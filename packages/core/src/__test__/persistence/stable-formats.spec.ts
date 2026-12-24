import { createPhysicalStorage } from "../../physical/composition/physical-storage-factory.js";
import { expect, it } from "vitest";
import {
  encodeManifest,
  decodeManifest,
  decodeControlHead,
  emptyManifest,
} from "../physical-fixtures.js";
import { encodeNode, decodeNode } from "../../physical/codecs/json/page-format.js";
import { encodeQueryCursor, decodeQueryCursor } from "../../query/model/cursor.js";

it("uses distinct stable V1 control, data manifest and B+Tree identities", () => {
  const bytes = encodeManifest(emptyManifest());
  const head = JSON.parse(Buffer.from(bytes).toString());
  expect(head).toMatchObject({ identity: "duraxis.stable.control", format: 1, outcomeRoot: null });
  expect(head.manifest).toMatchObject({ identity: "duraxis.stable.manifest", format: 1 });
  expect(decodeManifest(bytes)).toEqual(emptyManifest());
  const node = { type: "leaf" as const, keys: ["01"], values: ["AQ=="] };
  const page = encodeNode(node);
  expect(JSON.parse(Buffer.from(page).toString())).toMatchObject({
    identity: "duraxis.stable.bptree",
    format: 1,
  });
  expect(decodeNode(page)).toEqual(node);
  expect(() => decodeNode(Buffer.from(JSON.stringify(node)))).toThrow();
  for (const mutation of [
    { ...head, format: 2 },
    { ...head, identity: undefined },
    { ...head, outcomeRoot: undefined },
    head.manifest,
  ])
    expect(() => decodeControlHead(Buffer.from(JSON.stringify(mutation)))).toThrow();
});

it("uses authenticated stable cursor V1 and rejects colliding beta V1 and higher versions", () => {
  const ring = { activeKeyId: "key", keys: { key: new Uint8Array(32).fill(7) } };
  const schema = {
    name: "rows",
    fields: { id: { type: "string" as const, primary: true } },
    indexes: [],
  };
  const query = { collection: "rows" };
  const token = encodeQueryCursor(
    "generation",
    schema,
    query,
    { id: "one", document: {} },
    ring,
    "namespace",
  );
  const outer = JSON.parse(Buffer.from(token, "base64url").toString());
  expect(outer).toMatchObject({ identity: "duraxis.stable.cursor", version: 1 });
  expect(decodeQueryCursor(token, "generation", schema, query, ring, "namespace").id).toBe("one");
  for (const beta of [
    { ...outer, identity: undefined },
    ...[2, 3, 4].map((version) => ({ ...outer, version })),
  ])
    expect(() =>
      decodeQueryCursor(
        Buffer.from(JSON.stringify(beta)).toString("base64url"),
        "generation",
        schema,
        query,
        ring,
        "namespace",
      ),
    ).toThrow();
});

it("rejects the removed beta cursor configuration instead of silently ignoring it", async () => {
  const { DuraxisDatabase } = await import("../../database/duraxis-database.js");
  const { MemoryStorageDriver } = await import("@duraxis/storage-memory");
  expect(
    () =>
      new DuraxisDatabase({
        storage: new MemoryStorageDriver(),
        cursorSigningKey: new Uint8Array(32),
      } as never),
  ).toThrow("Unsupported beta cursor configuration");
});

it("tags stable V1 lock, lease and terminal outcome values and rejects beta representations", async () => {
  const { MemoryStorageDriver } = await import("@duraxis/storage-memory");
  const { OwnershipTables } = await import("../../concurrency/ownership-tables.js");
  const { OutcomeTable } = await import("../../recovery/outcome-table.js");
  const { StorageKeyManager } = await import("../../security/storage-key-manager.js");
  const { BPlusTree } = await import("../../indexes/bptree/bptree.js");
  const { BPlusTreeNodeStore } = await import("../../indexes/bptree/bptree-node-store.js");
  const storage = new MemoryStorageDriver(),
    keys = new StorageKeyManager();
  const tables = new OwnershipTables(storage, createPhysicalStorage({})),
    tree = new BPlusTree(new BPlusTreeNodeStore(storage, keys));
  const ownerId = "00000000-0000-4000-8000-000000000001",
    lock = { ownerId, fencingToken: "1" };
  const resource = tables.resource("rows", 1);
  const root = await tables.putLock(null, resource, lock);
  expect(
    JSON.parse(Buffer.from((await tree.get(root, Buffer.from(resource)))!).toString()),
  ).toMatchObject({ identity: "duraxis.stable.lock", format: 1 });
  const lease = { ...lock, lockCount: 1, priority: "1", expiresAt: 1000, state: "active" as const };
  const leases = await tables.putLease(null, lease);
  expect(
    JSON.parse(Buffer.from((await tree.get(leases, Buffer.from(ownerId)))!).toString()),
  ).toMatchObject({ identity: "duraxis.stable.lease", format: 1 });
  const { lockCount, ...betaLease } = lease;
  await expect(tables.putLease(leases, betaLease as never)).rejects.toThrow();
  const betaLockRoot = await tree.batch(null, [
    { type: "put", key: Buffer.from(resource), value: Buffer.from(JSON.stringify(lock)) },
  ]);
  await expect(tables.lock(betaLockRoot, resource)).rejects.toThrow(
    "Unsupported ownership record format",
  );
  const outcomes = new OutcomeTable(storage, createPhysicalStorage({ namespace: keys.namespace }));
  const outcomeRoot = await outcomes.record(null, ownerId);
  expect(Buffer.from((await tree.get(outcomeRoot, Buffer.from(ownerId)))!).toString()).toBe(
    `duraxis.stable.outcome:1|committed|${ownerId}`,
  );
  expect(await outcomes.status(outcomeRoot, ownerId)).toBe("committed");
  const betaOutcome = await tree.batch(null, [
    { type: "put", key: Buffer.from(ownerId), value: Buffer.from(`committed|${ownerId}`) },
  ]);
  await expect(outcomes.status(betaOutcome, ownerId)).rejects.toThrow("outcome identity");
  outcomes.dispose();
});
