import type { LogicalIndexRange } from "../model/query.js";
import type { PhysicalAccess } from "./physical-plan.js";
export class IndexRequiredError extends Error {
  public constructor(
    public readonly collection: string,
    public readonly reason: string,
    public readonly operation = "mutation",
    public readonly predicateFields: readonly string[] = [],
  ) {
    super(
      `Index required for ${operation} on ${collection}${predicateFields.length ? ` (fields: ${predicateFields.join(", ")})` : ""}: ${reason}`,
    );
    this.name = "IndexRequiredError";
  }
}
export function hasLogicalRange(range: LogicalIndexRange | undefined): boolean {
  return (
    range !== undefined &&
    [range.gt, range.gte, range.lt, range.lte].some((value) => value !== undefined)
  );
}
export function assertIndexedAccess(
  access: PhysicalAccess,
  depth = 0,
  seen = new Set<object>(),
): void {
  if (!access || depth > 64 || seen.has(access))
    throw new Error("Invalid or cyclic indexed access plan");
  seen.add(access);
  try {
    switch (access.type) {
      case "collection-scan":
      case "secondary-index-scan":
        throw new IndexRequiredError(access.collection, `unrestricted ${access.type}`);
      case "secondary-index-range-scan":
        if (!access.prefix.length && !hasLogicalRange(access.range))
          throw new IndexRequiredError(access.collection, "unrestricted secondary range");
        return;
      case "primary-range-scan":
        if (!hasLogicalRange(access.range))
          throw new IndexRequiredError(access.collection, "unrestricted primary range");
        return;
      case "union":
      case "intersection":
        for (const input of access.inputs) assertIndexedAccess(input, depth + 1, seen);
    }
  } finally {
    seen.delete(access);
  }
}
