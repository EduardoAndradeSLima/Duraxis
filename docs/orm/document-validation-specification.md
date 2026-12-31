<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Document admission and schema evolution

Core validates every persisted document field. Declared JSON columns and additional fields accept finite JSON primitives, dense arrays, and plain objects with enumerable string data properties. Nested null is valid JSON; a null column value still requires `nullable: true`. Declared scalar constraints and canonical UTC date normalization continue to apply. JSON negative zero is normalized to zero during capture so returned values agree with standard JSON storage.

Accessors, proxies (including proxy prototypes), serialization hooks, hidden or symbol properties, cycles, unsafe property names, unsupported prototypes, functions, symbols, bigint, undefined JSON children, and nonfinite numbers are rejected. Native proxy detection runs before reflection. Validation and estimation read property descriptors instead of invoking getters. Date columns accept ordinary, unmodified Date instances or canonical UTC strings in Core. Additional fields cannot contain Date objects.

A declared input column set to undefined retains the existing omitted-column convention. An additional field set to undefined is rejected. Missing required columns, nullable column values, and null values inside JSON remain distinct.

Direct insert, update, upsert, save and homogeneous mutation inputs, including Date identities used by administrative transformations, are captured before queuing or asynchronous storage work. Streaming batch inputs transfer their values as they are consumed; callers must keep values stable until consumption. The ORM maps declared own entity data properties and delegates document capture and JSON safety to Core. Chunk materialization receives captured values before estimating or serializing them.

## Resources

Database-bound admission uses the instance's effective resource limits. Working-size estimates include object/property overhead and UTF-16 strings; `maxDocumentBytes` measures the actual persisted UTF-8 JSON, excluding the record's primary key. These quantities intentionally differ. `maxDocumentDepth` is measured from the document root at depth zero. Mutation/query wrappers use separate allowances; they do not consume document depth, and predicate complexity keeps its own existing policy. Working reservations use the existing transaction and database scope hierarchy, and pending writes retain their existing count and byte reservations.

Reservations precede input cloning, schema normalization and generated default cloning. Captured inputs retain their reservation through their queued operation. Each operation releases temporary reservations on success or rejection; transaction cancellation and rollback close the enclosing scopes. Schema validation streams records and reserves temporary validation memory per row.

JSON traversal and cloning are iterative. Validated shallow documents use native JSON encoding when a conservative allocation bound fits the document limit; deep or near-limit documents retain iterative encoding. No proof is cached on caller-owned mutable values. Normal shallow control metadata can use native JSON encoding after a bounded iterative preflight proves hook-free values and safe depth; larger/deeper metadata uses the iterative encoder. The iterative encoder checks cumulative UTF-8 size while emitting standard JSON tokens; the bounded native path checks exact UTF-8 size before persistence. Oversized arrays receive an early length check. JavaScript property enumeration still allocates engine-managed key lists; resource estimates are admission bounds, not exact V8 heap accounting or a hard process-memory sandbox.

Static defaults are checked against effective document depth and aggregate serialized document size before collection creation or alteration publishes. Dynamic timestamp and UUID defaults use their serialized value shapes for the aggregate size check. Normalized decoded schema objects are detached, deeply frozen and reused, with cached default working-size estimates. Storage-head refreshes still parse and verify metadata. Collection-definition arrays are checked before iteration and their normalization uses an aggregate reservation. Each inserted document receives its own JSON default copy.

Unbound schema planning and metadata mapping do not invent a database resource policy. Effective limits apply when the schema enters a database transaction. The manifest retains its existing format and size limit.

## Concurrency

Commit preparation validates changed schemas over a streamed transactional view containing staged transformations. Schema and associated record/metadata changes are published by the same conditional control-head update.

A schema-only transaction can advance to a newer data generation if the catalog and observed metadata dependencies are unchanged and it has no record reads, record writes, predicates or live query contexts. Commit preparation then validates the latest committed records. Invalid concurrent inserts or updates reject the schema change. Record-dependent transformations retain their original snapshot and conflict when advancement would change their assumptions.

Transactions writing against an older catalog conflict after schema publication. A failed publication CAS returns through snapshot validation before retrying. Prepared candidates are reused only for the same data generation, so a newer generation cannot skip schema validation by reusing a previous candidate. Record-level rebasing remains available to unrelated data writes. A data writer that has only observed its own collections can advance past an unrelated collection schema change. Full-catalog observations, schema mutations and foreign-key dependencies retain conservative catalog conflict detection.

No new storage format, global lock, or resource manager is introduced. Live S3 integration tests require the repository's existing explicit credentials and opt-in; fake S3 transport tests exercise conditional-write races without an external service.

## Experimental field encryption

Core encrypts individual fields before staging writes from Core or ORM. Memory, Disk and S3 use the same field policy. Other fields, record identifiers, schema metadata and key identifiers remain visible in stored data and backups. Low-level snapshots expose the stored representation.

### Configure keys and read a field

This example generates disposable keys for an in-memory database. For persistent storage, load the same 32-byte keys from your application's secret store on every startup. Keep key material outside the schema.

```ts
import { randomBytes } from "node:crypto";
import { DuraxisDatabase } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const db = new DuraxisDatabase({
  storage: new MemoryStorageDriver(),
  encryption: {
    keys: { "notes-v1": randomBytes(32), "notes-v2": randomBytes(32) },
    activeKeyId: "notes-v2",
  },
});

try {
  await db.defineCollection({
    name: "readers",
    fields: {
      id: { type: "string", primary: true },
      name: { type: "string" },
      notes: { type: "string", encrypted: { mode: "randomized" } },
    },
    indexes: [],
  });
  await db.transaction((tx) =>
    tx.insertDocument("readers", { id: "r1", name: "Ada", notes: "Reserved copy" }),
  );

  const query = { collection: "readers", projection: ["name", "notes"] };
  const summary = await db.queryAll(query);
  // summary[0].document contains only name.
  const detail = await db.queryAll({ ...query, decrypt: ["notes"] });
  // detail[0].document contains name and notes.
} finally {
  await db.close();
}
```

Authorize the caller in the application before requesting plaintext. Document reads and write results omit encrypted fields by default. Use `queryAll`, `queryPage` or `query` for explicit decryption. See [repository and Query Builder examples](./repositories.md#experimental-field-decryption) for ORM property mapping.

| Query option             | Returned encrypted fields                            |
| ------------------------ | ---------------------------------------------------- |
| Omitted or `decrypt: []` | None, even when named in the projection.             |
| `decrypt: ["notes"]`     | Only `notes`, if selected and present.               |
| `decrypt: true`          | All selected encrypted fields present in the record. |

Unknown, repeated or unencrypted names in `decrypt` are rejected. Keep the same decryption option across cursor pages. Core decrypts after projection and skips the extra row used to detect the next page. Joins, root ID selections and relational queries reject explicit decryption, even when the join keys are public.

### Change the active field encryption key

An explicit field `keyId` takes precedence over `encryption.activeKeyId`. If both are omitted, Core uses the first key in JavaScript object enumeration order. Setting `activeKeyId` to an identifier absent from `encryption.keys` fails at database construction.

To switch from `notes-v1` to `notes-v2`, keep both keys configured and reopen the database with `activeKeyId: "notes-v2"` as shown above. New or changed `notes` values use `notes-v2`. Updating only `name` or saving the same `notes` value preserves the original ciphertext and key identifier.

When multiple instances share storage, load the new key on every reader and writer before any writer starts using it. Each database instance keeps the default selected at construction. Reopen each writer with the new `activeKeyId` to switch its default.

Reads use the identifier stored with each value. Changing the active key does not re-encrypt existing data. Keep historical keys available for every record and backup that references them.

### Rotating the default field key

The experimental `rotateEncryptionKey(sourceKeyId)` rewrites values protected by the source key on fields without an explicit `keyId`. Configure both keys and select the destination with `activeKeyId` before starting. Fields pinned to a key keep their original values. Rotation does not run generators or `onUpdate` rules.

Stop writers before the first call and keep them stopped across batches, restarts and final verification. Core checks inactivity and exclusive ownership on each call. The maintenance gate covers one driver instance for one call. Memory and Disk support this check. S3 does not, including in exclusive mode.

```ts
let batch = await db.rotateEncryptionKey("notes-v1", { maxRecords: 100 });
while (!batch.complete) {
  batch = await db.rotateEncryptionKey("notes-v1", {
    maxRecords: 100,
    continuation: batch.continuation,
  });
}
console.log(batch.references);
```

Each call scans up to 100 primary entries by default (1–10,000), including skipped entries. The inspection traversal limits below also apply. `rotatedFields` counts fields rewritten by this call. Each write batch commits atomically. Keep following the continuation even when the count is zero. The final pass authenticates the persisted values again in bounded batches. Only a completed pass returns `references`. Explicit fields and schema declarations can still require the source key.

Save the last successful continuation. Use the same namespace, field keys, active key and stable cursor keys after reopening. If a continuation expires or the database changes, restart without a continuation. Already rotated fields are authenticated and skipped. For `CommitOutcomeUnknownError`, check `resolveCommitOutcome(error.transactionId)` before restarting. A cancelled or failed batch does not undo earlier commits. Retain historical keys for snapshots and backups.

### Inspecting field key references

Use the experimental `db.inspectEncryptionKeyReferences(keyId)` to check the current snapshot after switching the default key. The inspection authenticates stored encrypted fields, including values written with other keys. It does not return plaintext or rewrite records.

| Report field       | Meaning                                                                   |
| ------------------ | ------------------------------------------------------------------------- |
| `defaultFields`    | Stored values using this key on fields without an explicit `keyId`.       |
| `explicitFields`   | Stored values using this key on fields with an explicit `keyId`.          |
| `schemaReferences` | Field declarations naming this key, including those in empty collections. |
| `isActiveKey`      | Whether this instance uses this key by default for new writes.            |

With the `readers` collection above, insert a second reader before closing the database. A limit of one entry per call lets you observe the continuation.

```ts
await db.transaction((tx) =>
  tx.insertDocument("readers", { id: "r2", name: "Bea", notes: "Renewed loan" }),
);

let report = await db.inspectEncryptionKeyReferences("notes-v2", { maxRecords: 1 });
// The first batch counts one stored value and returns a continuation.
while (!report.complete) {
  report = await db.inspectEncryptionKeyReferences("notes-v2", {
    maxRecords: 1,
    continuation: report.continuation,
  });
}
// report.defaultFields is 2 and report.continuation is null.
```

Omit `maxRecords` for a full scan. Set it to an integer from 1 to 10,000 to limit primary index entries per call, including skipped entries. Value counts are cumulative. Use the last report without adding earlier counts. Only `complete: true` with `continuation: null` indicates a finished scan.

Inspection reads records in collections with encrypted fields. Even a scan that finds no matches can incur storage requests and authentication work. The first read or authentication error stops the inspection.

Each call acquires a snapshot before starting the traversal budget. Use `maxReads`, `maxReadBytes`, `maxWorkingBytes` and `maxDurationMs` to limit that traversal. Snapshot acquisition has its own lifetime limit. An already aborted signal prevents acquisition. Cancellation during acquisition is observed when acquisition finishes, so allow for this delay when setting application deadlines.

Resume with the same key ID and field encryption configuration. To resume after reopening, configure stable [cursor keys](../operations/cursor-specification.md). If the snapshot changes or the continuation expires, start a new inspection. A failed read, missing object, authentication failure, cancellation or exhausted traversal budget rejects the call. After a transient read failure, retry with the last successful continuation while it remains valid.

Concurrent writes can invalidate a continuation between calls. If the scan repeatedly restarts, run it during a quieter period. Even a completed scan with zero references cannot establish that a key is safe to remove. Check other writers and retain keys required by older snapshots and backups.

### Persistence and recovery

Core validates supplied values and encrypts them with AES-256-GCM using a fresh nonce. The authenticated context binds each value to its namespace, collection, record key, field, format version and resolved key identifier. The value format version is independent of the schema version.

Missing configured schema keys prevent access to the encrypted catalog. If a historical default key is absent, public reads and unrelated partial updates can still succeed. Reading or replacing a value that needs that key fails explicitly. Incorrect key material fails authentication. Core never falls back to writing plaintext.

Core encrypts fields before handing records to the physical codec. The catalog keeps the declared field type, while the record layout stores the encrypted envelope as JSON. In-place record conversion and APSE reorganization preserve these envelopes without decrypting the fields. `migratePhysicalStorage()` rejects catalogs with encrypted fields before copying any records because each envelope is authenticated for its original namespace.

For [S3 ownership recovery](../reference/s3-details.md), pass the database encryption configuration to the offline verifier, for example `validate: (reader) => verifyOfflineRecovery(reader, { encryption })`. Structural integrity checks can succeed without reading every encrypted value. During restore testing, explicitly decrypt representative records for each historical key before resuming traffic.

### Schema and resource limits

Use a new collection or add a field with no existing values. Commit the schema change before populating the field in a second transaction. Adding and populating it together fails validation and rolls back both changes. Core rejects changes to an encrypted definition, conversion of a declared plaintext field and schema transformations involving encrypted documents. These transitions require a separate migration strategy.

Encrypted fields cannot use `generated`, `onUpdate`, defaults (including `null`), primary keys, uniqueness, secondary indexes or foreign keys. Filtering, ordering, grouping, aggregation and join keys cannot depend on encrypted values. Raw relational selections of encrypted fields, including aliases, are unsupported. Analysis omits encrypted fields from field statistics.

The stored envelope and Base64URL encoding count toward document and pending write limits. Temporary buffers and retained values consume working memory. Decrypted results count toward materialized result limits. A value that fits in plaintext can exceed the configured limit after encryption.

Projection limits decryption. Physical reads depend on the record format, driver and cost model. Segmented records can use authenticated ranges. Reading the directory can require an additional request, so the optimizer may choose a full read. JSON records require complete verification.
