<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# core detailed contracts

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

`LogicalQuery.joins` describes INNER and LEFT equality joins between aliased collections. The planner selects primary, unique or composite-prefix secondary indexes, and `BatchedIndexJoin` executes bounded multi-lookups on a shared snapshot. `resultMode: "roots"` preserves complete root graphs before pagination; `root-ids` supports counting without retaining graphs. Missing target indexes and joined pessimistic locks are rejected. See [join API, execution and resource semantics](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/queries/join-specification.md) and [measured benchmarks](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/engineering-reports/join-benchmarks-2026-12-02.md).

Cooperating shared-storage writers use conditional publication and distributed ownership; see [distributed concurrency](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/transactions/distributed-specification.md). Requires Node.js 24.15.0+.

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

Run `npx --package @duraxis/cli@latest duraxis init` to generate one source-root configuration. NestJS AppModule integration is automatic; standalone applications call the public runtime factories. See the [shared configuration API and examples](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/cli/setup-reference.md) and [setup guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/cli/setup-reference.md).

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

## Native relational aggregation

`aggregate()` streams relational records, and `aggregateAll()` materializes them under the
configured result budget. Both are available on `DuraxisDatabase` and `Transaction`.
Relational records contain selected aliases; they have no synthetic record ID.

```ts
const query = {
  collection: "comments",
  where: { type: "comparison", field: "fk_diagram_id", operator: "eq", value: diagramId },
  relational: {
    select: [
      { type: "field", field: "node_id", alias: "nodeId" },
      { type: "aggregate", function: "count", field: "*", alias: "count" },
    ],
    groupBy: ["node_id"],
    having: { type: "comparison", field: "count", operator: "gte", value: 2 },
  },
  orderBy: [{ field: "count", direction: "DESC" }],
  limit: 10,
} as const;
for await (const row of database.aggregate(query)) console.log(row.nodeId, row.count);
const rows = await database.aggregateAll(query);
await database.transaction(async (transaction) => {
  await transaction.insertDocument("comments", comment);
  // Includes this transaction's pending insert, updates and deletes.
  console.log(await transaction.aggregateAll(query));
});
```

Expressions are data, not SQL or callbacks. Supported functions are `count`,
`countDistinct`, `sum`, `avg`, `min`, and `max`. Only `count` accepts `"*"`.
Use `relational.distinct: true` for distinct projected result records. Field-only
selections are supported without grouping. Non-aggregate selected fields must be grouped
when any aggregate or grouping is present. HAVING and result ordering reference output aliases.
Aliases must be unique safe identifiers of at most 64 characters; `__proto__`, `constructor` and `prototype` are rejected.

`COUNT(*)` counts qualifying input rows. All other aggregate arguments ignore missing
and null values. Empty global input produces one record: counts are zero and other
aggregates are null. Empty grouped input produces no records. Missing grouping values
belong to the null group. SUM/AVG accept numbers; MIN/MAX accept strings, finite numbers,
booleans and dates using the existing index scalar ordering. Compensated summation reduces
floating-point cancellation; results remain IEEE-754 numbers, not exact decimal arithmetic.
Non-finite numeric results and unsafe integer counters throw instead of producing partial values.

JOINs run before aggregation, without entity hydration or root deduplication. For example,
with an ordinary indexed LEFT JOIN in `joins`, selecting
`{ type: "aggregate", function: "count", field: "child.value", alias: "matched" }`
ignores unmatched child bindings. COUNT(*) counts joined rows, including multiplication
from multiple to-many joins. Locking, entity projections, root result modes and cursors are
unsupported on relational queries and are rejected explicitly. Use `aggregate()`, not
`query()`, for relational selections.

### Index coverage and execution

A composite index on `[fk_diagram_id ASC, node_id ASC]`, with complete row coverage,
can serve the equality-filtered grouped count above directly from encoded index keys.
The equality prefix is excluded when proving contiguous grouping order. Index-only plans
avoid document-object GETs, JSON decoding and hydration; primary-key-only scans serve
unfiltered counts. Secondary indexes omit missing indexed fields. Coverage therefore
requires each index component to be required or guaranteed present by the predicate;
global aggregates can also prove that omitted rows contribute nothing when every accumulator ignores the same missing indexed argument. Otherwise the engine uses a document-producing path. Explicit nulls are indexed separately
from missing values. Index values are decoded from the existing persistent key format.

Partially covering restrictive index paths filter covered predicates first and retrieve
surviving documents through bounded lookup windows, preserving candidate order. Residual
predicates remain in the pipeline. Schema changes inside a transaction can require the
existing document fallback until the new indexes are committed. Pending writes shadow
committed entries; aggregate reads retain ordinary predicate dependencies and snapshot
conflict detection.

Global aggregation retains accumulator state rather than input rows. Ordered grouping
retains one active group. Other grouping uses a resource-bounded hash table; COUNT DISTINCT
and hash DISTINCT retain distinct keys and can exhaust their budget. No external aggregation
or silent truncation is performed. ORDER BY with LIMIT uses a stable bounded Top-K heap;
without LIMIT, sorting retains result records under the working-memory budget. Result-value tie-breaks make Top-K choices independent of access path; identical records retain arrival order. Hash
aggregation must consume input before its first result; streaming grouping can emit completed
groups incrementally. `aggregateAll()` additionally enforces result-row/result-byte limits.
Cancellation, errors, iterator return and transaction/database closure release query scopes.
Iteration after transaction closure is rejected.

```ts
const explanation = await database.explain(query);
console.log(explanation.aggregationStrategy, explanation.indexOnly);
console.log(explanation.requiredFields, explanation.operators);
await database.aggregateAll(query, {
  signal: abortController.signal,
  onMetrics(metrics) {
    console.log(metrics.documentsRetrieved, metrics.storageReads, metrics.storageBytes);
    console.log(metrics.entriesExamined, metrics.nodesVisited);
    console.log(metrics.aggregateInputRows, metrics.aggregateOutputRows, metrics.groupsCreated);
    console.log(metrics.peakWorkingBytes, metrics.durationMs);
  },
});
```

Metrics are observations of the executed query context, not planner estimates. Storage reads
and bytes count logical driver GETs and returned payload bytes; a storage driver's internal
requests, retries and wire-envelope overhead require driver/transport instrumentation.
Peak working bytes are accounted resource reservations, not process RSS. EXPLAIN also reports
late materialization, MIN/MAX boundary eligibility, grouping and DISTINCT strategies, Top-K and retained-state
requirements. A single eligible MIN or MAX uses the appropriate index direction and stops at
the first non-null qualifying value. Mixed aggregate selections share one traversal.

See [measured aggregation benchmarks](https://github.com/Joaopdiasventura/Duraxis/blob/main/benchmarks/results/aggregates-2026-12-03.md)
for reproducible local workloads, observed GET reductions and measurement limitations.
Supplied aggregate physical plans may be executed through `executePlan(query, plan)`;
they must match the validated planner output for that exact relational query and catalog.

Relational fields are declared scalar columns. JSON columns are rejected as raw selections,
aggregate arguments, grouping keys and DISTINCT values. Aggregate result sorting uses the
query working-memory budget; it does not use entity-query sort spill stores.

Coverage is analyzed per join alias as well as for the root. Covered target bindings use the
existing batched lookup iterators and encoded keys. Partially covered targets evaluate
covered ON and safely pushed INNER JOIN predicates before bounded document retrieval;
the full predicate is retained after retrieval. Foreign values outside a primary-key
lookup domain are unmatched bindings. If a target's only usable index is sparse
and cannot cover all relevant matches, the batched join uses a bounded, predicate-filtered
collection fallback; `require-index` rejects that fallback. Transaction-local index changes
also use the existing snapshot's document path until the index is committed.

Legacy string values containing unpaired UTF-16 surrogates cannot be reconstructed losslessly
from their UTF-8 index keys. Ambiguous replacement-character entries are validated against
the original documents. This conservative runtime fallback preserves raw values; actual
metrics report those reads even when EXPLAIN identifies a normally covering access path.

`aggregateInputRows` counts rows delivered to aggregation or raw projection after physical
filtering/boundary optimizations. `aggregateOutputRows` counts records emitted after HAVING,
DISTINCT, sorting and LIMIT. `groupsCreated` counts initialized group states before HAVING.
