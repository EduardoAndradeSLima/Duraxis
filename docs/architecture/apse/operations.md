<p align="center">
  <img src="../../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# APSE configuration and physical administration

```typescript
import { DuraxisDatabase } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const database = new DuraxisDatabase({
  storage: new MemoryStorageDriver(),
  physicalStorage: {
    strategy: "adaptive",
    records: { policy: "selective" },
    indexes: {
      policy: "adaptive",
      pageBytes: { min: 4096, target: 16384, max: 262144 },
      maxEntries: 4096,
      targetOccupancy: 0.75,
      maintenance: { mode: "manual" },
      overrides: { "orders/customer": { pageBytes: { target: 8192 } } },
    },
  },
});
```

Omitting `physicalStorage` selects CPSE. `recordFormat` belongs to CPSE and cannot
accompany APSE selection. The runtime captures the strategy at construction.
Record default is compact. Index default is fixed, 16 KiB target, 4,096 maximum
entries, 75% target occupancy; these are conservative implementation defaults,
not claims of optimality. Page limits must be within 256 bytes..1 MiB and ordered
min ≤ target ≤ max; field/key/value codec bounds still apply. Occupancy must be
0.5..0.95. `leafBytes` and `internalBytes` can independently lower byte targets.
`pageBytes.max` is persisted as the hard page limit; `pageBytes.target` supplies
the default leaf and internal fill targets. Existing roots retain their persisted
policies, even after changing these options.
An index name is `primary` or `collection/index`; coordination trees use their
captured policy. Record policies are compact, grouped (four present fields per
group) and selective. Additional-field layouts use complete reads.

## ORM and NestJS

Use the same configured Core database with the existing ORM:

```typescript
import { DuraxisORM } from "@duraxis/orm";
// Order is an existing decorated entity; database is configured above.
const orm = new DuraxisORM({ database, entities: [Order], schema: { mode: "create" } });
await orm.initialize();
const orders = orm.getRepository(Order);
```

Nest forwards the existing connection's `database` options:

```typescript
import { DuraxisModule } from "@duraxis/nestjs";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

DuraxisModule.forRoot({
  driver: () => new MemoryStorageDriver(),
  entities: [],
  database: { physicalStorage: { strategy: "adaptive" } },
});
```

ORM grouped/selective partial saves preserve unselected fields and generated
values. Nest shutdown releases APSE resources. These paths have integration tests.

## Manual reorganization

```typescript
const indexDecision = await database.reorganizePhysicalIndex({
  authorize: true,
  index: "primary",
  targetPageBytes: 8192,
  maxEntries: 100_000,
  maxBytes: 16 * 1024 * 1024,
  horizonOperations: 100_000,
});
```

`changed: false` explains insufficient evidence or an unamortized proposal.
Approved rebuilds validate ordering, occupancy and exact key/value contents before
normal transactional publication. Entry/input-byte and staged-page-byte budgets
bound work. Concurrent intervening commits cause the shared transaction conflict
path; cancellation/failure leaves the previous root visible. Historical roots
remain readable. Publication uncertainty uses the existing outcome APIs.

```typescript
const batch = await database.reorganizePhysicalRecords("orders", {
  authorize: true,
  // Omit policy to compare all three policies on the actual batch.
  // Omit projectedFields to use qualified observed field combinations.
  projectedFields: ["status", "total"],
  expectedReads: 1000,
  maxRecords: 100,
  maxBytes: 4 * 1024 * 1024,
});
// Continue with after: batch.continuation while it is non-null.
```

The expected reads are an explicit administrator forecast per record. Small or
unprofitable changes return zero conversions. Each committed batch is consistent;
there is no automatic background conversion. Shared resource limits and AbortSignal
apply. For monetary reorganization, configure `requestPriceUsd`,
`writeRequestPriceUsd`, `transferPricePerGbUsd` and a positive `monetaryUnitUsd`
in the existing optimizer storage profile. Optional `storagePricePerGbMonthUsd`
prices retained bytes over `horizonMonths` (default one month) for physical
optimization. These are estimates under explicit pricing, not measured billing.
No default currency prices are assumed.

## Physical migration

Create a separate empty destination with a different namespace. Use separate Disk
drivers/directories for Disk databases. Keep source writes stopped between batches.

```typescript
let progress;
do {
  progress = await source.migratePhysicalStorage(destination, {
    authorize: true,
    maxRecords: 100,
    maxBytes: 4 * 1024 * 1024,
  });
} while (progress.phase !== "ready");
await source.migratePhysicalStorage(destination, { authorize: true, cutover: true });
```

Progress is authenticated and committed with imported data. Reopen the same source
and destination to resume. Changed source/destination generations reject resumption.
The process copies documents and opaque KV metadata, transfers sequence high-water
marks, remaps live idempotency receipts, then checks rows in both directions and
verifies physical integrity before cutover. The source is preserved. Reconfigure
application routing explicitly only after the cutover receipt. See the enforced
[migration restrictions](README.md#operational-limits).

CLI uses the existing named connections from `defineDuraxisConfig`:

```console
duraxis physical:migrate --database source --destination target --batch-records 100 --batch-bytes 4194304 --yes --json
duraxis physical:migrate --database source --destination target --cutover --yes --json
duraxis physical:reorganize-index primary --database target --target-page-bytes 8192 --yes --json
```

Repeat migration batches until phase `ready`; request `--cutover` only then. Disk
ownership and runtime cleanup are tested across CLI processes. These commands do
not run logical schema migrations or silently replace source connections.

Before offline recovery of a namespace used with pessimistic transactions, run
`await database.cleanupOwnership()` while the runtime is quiescent, then close it.
Offline recovery retains the shared requirement that no lock entries or active
leases remain; revoked ownership does not authorize bypassing that requirement.

An executable [APSE migration and ORM example](../../examples/apse.ts) is compiled
and run by `pnpm validate:docs:examples`; it checks generated-value continuity
and preserves the source database.
