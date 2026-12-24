import type { OwnershipLock, OwnershipLease } from "../commit/metadata-models.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sequence = /^[1-9][0-9]{0,77}$/;

export function validateOwnership(value: unknown, lease: true): asserts value is OwnershipLease;
export function validateOwnership(value: unknown, lease: false): asserts value is OwnershipLock;
export function validateOwnership(
  value: unknown,
  lease: boolean,
): asserts value is OwnershipLock | OwnershipLease;
export function validateOwnership(
  value: unknown,
  lease: boolean,
): asserts value is OwnershipLock | OwnershipLease {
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
