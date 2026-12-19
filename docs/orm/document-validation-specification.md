<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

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

## Experimental field encryption metadata

Core's `FieldDefinition` and ORM's `@Column` accept `encrypted: { mode: "randomized", keyId: "personal-data" }` for schema validation and export. The optional `keyId` identifies a key. Keep key material outside the schema. The experimental value metadata contract requires a format version and a resolved key identifier.

The value format version is independent of the schema version. Each encrypted value must identify the key used at write time, even when the schema omits `keyId`. Changing the default key must not change how existing values are read.

Encrypted fields cannot use `generated` or `onUpdate`, or declare defaults (including `null`), primary keys, uniqueness, secondary indexes or foreign keys. Query validation rejects filtering, ordering, grouping, aggregation and joins that use encrypted values as keys. Entity projections can name encrypted fields. Raw relational selections of encrypted fields, including aliases, are unsupported.

When serializing a partial update, ORM omits absent and `undefined` properties. An explicit `null` for a nullable column remains an update.

Configure `DuraxisDatabase` with `encryption: { keys: { personal: keyBytes } }` using 32-byte keys. Supply the same keys when reopening the database. Fields without a key identifier use the first key in JavaScript object enumeration order for new writes. Keep keys available for as long as stored data or backups reference them.

Core validates supplied values before encrypting them with AES-256-GCM. The authenticated context includes the namespace, collection, record key, field, format version and resolved key identifier. Unchanged fields retain their previous encrypted representation. Document reads and write results omit encrypted fields by default. Low-level snapshots expose the stored representation.

For a single-collection document query, pass `decrypt: ["notes"]` to read specific encrypted fields or `decrypt: true` to decrypt all selected encrypted fields. For example, `db.queryAll({ collection: "readers", projection: ["name"], decrypt: true })` returns only the name in each document. The projection limits which values can be decrypted. An empty decryption list selects none. Unknown, repeated or unencrypted field names are rejected.

Core decrypts returned rows after projection and skips the extra row used for pagination. Keep the same decryption option across cursor pages. Joins, root ID selections and relational queries reject explicit decryption. Applications must authorize access before requesting plaintext.

Use new collections or add a field with no existing values in a separate schema transaction. Changing an existing encrypted definition or enabling encryption on an existing plaintext definition requires a migration. Schema transformations involving encrypted documents are currently rejected.
