import type { Manifest } from "./metadata-models.js";
import type { PhysicalReferenceStrategy } from "../physical/contracts/physical-reference-strategy.js";
import {
  validateCollection,
  assertRuntimeSchemaSupported,
  indexId,
} from "../catalog/collection-schema-model.js";

export const TRANSACTION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function validateManifest(manifest: Manifest, keys: PhysicalReferenceStrategy): void {
  if (manifest.format !== 1) throw new Error("Invalid Duraxis manifest format");

  if (manifest.transactionId != "" && !TRANSACTION_ID.test(manifest.transactionId))
    throw new Error("Invalid manifest transaction ID");

  if (manifest.transactionId == "") {
    if (manifest.commitHead != null) throw new Error("Unexpected commit head");
  } else {
    if (manifest.commitHead == null) throw new Error("Missing commit head");

    keys.validateCommitKey(manifest.commitHead);
  }

  if (manifest.primaryRoot != null) keys.validateIndexNodeKey(manifest.primaryRoot);

  const expected = new Set<string>();

  for (const [name, schema] of manifest.catalog) {
    validateCollection(schema);
    assertRuntimeSchemaSupported(schema);

    if (name != schema.name) throw new Error("Collection catalog name mismatch");
    for (const index of schema.indexes) expected.add(indexId(name, index.name));
  }

  for (const [name, root] of manifest.indexRoots) {
    if (!expected.has(name)) throw new Error(`Undeclared index root: ${name}`);

    if (root != null) {
      keys.validateIndexNodeKey(root);

      if (manifest.primaryRoot == null)
        throw new Error("Secondary index cannot contain data without a primary root");
    }
  }

  for (const name of expected)
    if (!manifest.indexRoots.has(name)) throw new Error(`Missing index root: ${name}`);
}

export function validateControlOwnership(
  head: { lockRoot: unknown; leaseRoot: unknown; fencingSequence: unknown; outcomeRoot: unknown },
  keys: PhysicalReferenceStrategy,
): void {
  for (const root of [head.lockRoot, head.leaseRoot, head.outcomeRoot])
    if (root !== null) {
      if (typeof root !== "string") throw new Error("Invalid control root");

      keys.validateIndexNodeKey(root);
    }

  if (
    typeof head.fencingSequence !== "string" ||
    !/^(0|[1-9][0-9]{0,77})$/.test(head.fencingSequence)
  )
    throw new Error("Invalid fencing sequence");
}
