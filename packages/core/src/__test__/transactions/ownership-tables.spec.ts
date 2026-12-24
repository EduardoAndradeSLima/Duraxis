import { createPhysicalStorage } from "../../physical/composition/physical-storage-factory.js";
import { it, expect } from "vitest";
import { MemoryStorageDriver } from "@duraxis/storage-memory";
import { OwnershipTables } from "../../concurrency/ownership-tables.js";
it("shares immutable lock and lease roots across independent table instances", async () => {
  const storage = new MemoryStorageDriver();
  const first = new OwnershipTables(storage, createPhysicalStorage({})),
    second = new OwnershipTables(storage, createPhysicalStorage({}));
  const ownerId = "00000000-0000-4000-8000-000000000001";
  const lock = { ownerId, fencingToken: "1" };
  const resource = first.resource("accounts", 42);
  const root = await first.putLock(null, resource, lock);
  expect(await second.lock(root, resource)).toEqual(lock);
  expect(await second.lock(null, resource)).toBeNull();
  const next = await first.putLock(root, resource, { ...lock, fencingToken: "2" });
  expect(await second.lock(root, resource)).toEqual(lock);
  expect((await second.lock(next, resource))?.fencingToken).toBe("2");
  const lease = { ...lock, priority: "1", lockCount: 1, expiresAt: 1000, state: "active" as const };
  const leases = await first.putLease(null, lease);
  expect(await second.lease(leases, ownerId)).toEqual(lease);
  expect(
    new Set([
      first.resource("accounts", 42),
      first.resource("accounts", "42"),
      first.resource("accounts", new Date(42)),
    ]).size,
  ).toBe(3);
  await expect(first.putLock(root, resource, { ...lock, fencingToken: "01" })).rejects.toThrow(
    "identity",
  );
  await expect(first.putLease(leases, { ...lease, expiresAt: NaN })).rejects.toThrow("lease");
});
