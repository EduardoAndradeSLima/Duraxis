# @duraxis/core

The embedded Duraxis engine uses a `StorageDriver` for catalogs, documents, indexes, manifests, and commit history. It exposes transactions, snapshots, queries, and maintenance.

## Installation

Install a storage driver as well:

```bash
pnpm add @duraxis/core @duraxis/storage-memory
npm install @duraxis/core @duraxis/storage-memory
yarn add @duraxis/core @duraxis/storage-memory
```

## Usage

```ts
import { DuraxisDatabase } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const database = new DuraxisDatabase({ storage: new MemoryStorageDriver() });

await database.defineCollection({
  name: "notes",
  fields: { id: { type: "string", primary: true }, title: { type: "string", required: true } },
  allowAdditionalFields: true,
  indexes: [],
});

await database.transaction(async (transaction) => {
  await transaction.insertDocument("notes", { id: "1", title: "Duraxis" });
});

const note = await database.getDocument("notes", "1");
await database.close();
```

## Main API

- `DuraxisDatabase`, `Transaction`, and snapshot reads;
- collection, field, and index definitions;
- query validation, planning, and execution;
- B+ trees, primary and secondary indexes, and consistency checks;
- recovery, integrity checks, history checkpoints, and garbage collection;
- conflict, transaction state, and unknown commit outcome errors.

The only runtime package dependency is `@duraxis/storage`. Install drivers separately. `@duraxis/orm` adds entities and repositories.

## Native indexed joins

`LogicalQuery.joins` describes INNER and LEFT equality joins between aliased collections. The planner selects primary, unique or composite-prefix secondary indexes, and `BatchedIndexJoin` executes bounded multi-lookups on a shared snapshot. `resultMode: "roots"` preserves complete root graphs before pagination; `root-ids` supports counting without retaining graphs. Missing target indexes and joined pessimistic locks are rejected. See [join API, execution and resource semantics](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/batched-index-joins.md) and [measured benchmarks](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/join-benchmarks-2026-12-02.md).

Duraxis is at `0.x`; guarantees depend on the driver and the persisted format may evolve. Cooperating shared-storage writers use conditional publication and distributed ownership; see [distributed concurrency](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/distributed-concurrency.md). Requires Node.js 24.15.0+.

## Transactional schema evolution

Transactions expose `getCollectionDefinitions()`, `alterCollection(name,
definition)`, `dropCollection(name)`, and streaming `scanCollection(name)`.
Catalog changes are visible to subsequent transaction operations. Replacement
validates existing and pending documents against the final schema, including
foreign keys; indexes rebuild when indexed field definitions change. Collection
drops remove logical records and index roots while captured snapshots retain
visibility. Physical deletion remains the garbage collector's responsibility.
A dropped collection cannot be recreated in the same transaction.

Trusted subsystems can use `getMetadata(namespace)` and `putMetadata(namespace,
bytes)` for protected transactional metadata. Ordinary raw-key writes still
reject reserved namespaces. This is an explicit internal extension mechanism,
not access control against code with direct storage access. Metadata uses existing
primary-tree entries and format-1 manifests. Older Core versions cannot perform
all full-tree operations on databases containing these new reserved entries;
upgrade Core before adopting migrations and do not downgrade migrated databases.

Affected-schema validation stages final records in memory. Streaming reads do not
bound transaction memory, and schema-mutated index queries may scan and sort.
For versioned evolution use [`@duraxis/migrations`](https://github.com/Joaopdiasventura/Duraxis/blob/main/packages/migrations/README.md).

## CLI project setup

Run `npx --package @duraxis/cli@latest duraxis init` to generate one source-root configuration. NestJS AppModule integration is automatic; standalone applications call the public runtime factories. See the [shared configuration API and examples](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/cli-setup.md) and [setup guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/cli-setup.md).

`defineDuraxisConfig`, `selectDuraxisConnection`, `normalizeDuraxisConnection`, `duraxisDriverContext` and `createDatabase` are framework-independent exports. Configuration accepts a driver/driver factory or a centralized named `connections` map. Core does not import ORM, NestJS or CLI. `createDatabase` owns factory-created drivers and closes them on initialization failure and default shutdown; supplied instances remain externally owned unless requested.

## JSON columns and field constraints

```typescript
import type { JsonValue } from "@duraxis/core";

await database.defineCollection({
  name: "profiles",
  fields: {
    id: { type: "string", primary: true },
    metadata: { type: "json", default: {} },
    name: { type: "string", minLength: 3, maxLength: 100 },
    score: { type: "number", min: 0, max: 100, integer: true },
  },
  indexes: [],
});
```

JSON columns store standard JSON values directly in documents using the existing
`JSON.stringify()` / `JSON.parse()` format. Objects, arrays, strings, finite numbers,
booleans and nested nulls are supported. Root null requires `nullable: true`; omitted
required columns need an explicit value or default. Each insertion gets an independent
copy of a literal JSON default, including arrays and objects with `kind` or `version` keys.
Unsupported JavaScript values, cycles, sparse arrays, accessors, serialization hooks,
and unsafe keys (`__proto__`, `constructor`, `prototype`, `toJSON`) are rejected.
Document size, depth and working memory limits still apply.

JSON columns support whole-column retrieval and projection. They cannot be primary or
foreign keys, unique columns, index components, scalar comparison operands, or sorting
fields. Null and missing predicates remain available where the query access policy
permits them. Internal path queries, structural equality, JSON indexing, and partial
JSON updates are not supported. Updating a JSON column replaces its entire value.

String length limits are inclusive and count Unicode code points without truncation.
Limits must be non-negative safe integers. Numeric limits are inclusive and finite;
`integer: true` uses `Number.isInteger()`, without rounding or clamping. All constraints
apply to explicit, default, and generated values through Core validation.

## Outcome retention and bounded verification

Data/control transaction publication now includes a copy-on-write outcome index root in the
same authoritative CAS. `getCommitStatus()` returns `committed`, `not_committed`, or `unknown`;
`resolveCommitOutcome()` exposes their uppercase equivalents. Missing evidence means UNKNOWN,
including after expiration of transient receipts. A conclusive aborted ownership receipt is
copied into the durable index in the same CAS that removes the receipt. Checkpoints and GC
retain the outcome index. There is no time-based pruning: durable publication/terminal evidence
is retained indefinitely, independently of compacted history. This consumes storage proportional
to transaction count. Read-only optimistic transactions do not publish a durable identity.

`verifyHistory()`, `getCommitStatus()` and `verifyIntegrity()` accept `TraversalOptions` for
references, reads, cumulative read bytes, working bytes, per-object bytes, errors, depth,
duration and cancellation. Resource exhaustion and cancellation throw their own errors rather
than reporting data corruption. A smaller budget can reject a valid large database.
`verifyHistoryPage({ pageSize, start, ...budgets })` verifies at most 10,000 records per call
(default 256) and returns `{ checked, next, head }`. Begin without `start` and pass each returned
`next` to continue. The returned reference is an administrative continuation, not an authenticated
proof of complete verification. Concurrent checkpoints/GC can invalidate an old continuation;
missing records fail explicitly. Keep an exclusive maintenance window when a stable complete
history verification is required across calls.

These budgets estimate engine-owned working memory; they are not a hard V8 heap or RSS cap.
Cancellation returns promptly and retains admission for unresponsive I/O until it settles.
Built-in adapters receive the cancellation signal. Index consistency checks stream expected
entries and actual cardinality instead of building complete maps.
