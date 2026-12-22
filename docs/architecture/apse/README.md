<p align="center">
  <img src="../../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Adaptive Physical Storage Engine (APSE)

APSE is a stable, opt-in physical engine for applications that need its configurable page and record policies. CPSE remains the default. Supported built-in codecs, record/index policies and official Memory, Disk and S3 drivers have functional stability; automatic maintenance and custom codecs/drivers remain experimental. APSE performance varies by workload and may regress against CPSE; review the [measured qualification evidence](qualification.md) before choosing it.

## Choose an engine and a codec

An engine organizes pages, indexes and persistence. A codec defines how records, pages, metadata and references are represented. They are selected independently.

### Configuration excerpt

```ts
import { DuraxisDatabase } from "@duraxis/core";
import { AsyncDiskStorageDriver } from "@duraxis/storage-disk";

const storage = await AsyncDiskStorageDriver.open({ directory: "./data/orders" });
const database = new DuraxisDatabase({
  storage,
  physicalStorage: { strategy: "adaptive" },
  physicalCodec: "binary",
});
```

This excerpt uses a separate Disk directory for an APSE/Binary composition. In an application, close the database and the caller-owned driver in `finally`; use the [complete APSE example](../../examples/apse.ts) for initialization, transaction and cleanup.

Use separate namespaces for separate engine/codec compositions. `physicalCodec` accepts `"json"`, `"segmented"`, `"binary"` or a custom codec constructor. CPSE defaults to JSON; APSE defaults to Binary. CPSE's legacy `recordFormat` option remains available and cannot be combined with `physicalCodec`. See the [physical storage architecture](../physical-storage-strategies.md) for custom codec contracts.

## Persistence identity and compatibility

New compositions persist a codec-independent marker binding the engine identity to the codec's persisted `formatIdentity`. Admission checks that identity before interpreting codec-specific metadata. A normal open may resume a matching marker-only initialization; an incompatible composition is rejected before it mutates the namespace. Offline recovery verification is read-only and does not create a missing manifest or marker.

Existing markerless CPSE JSON and supported JSON/Segmented mixed records remain readable under their compatible CPSE configuration. Existing markerless APSE Binary V1 databases remain readable with APSE and Binary. Other markerless experimental combinations are rejected. Selecting another engine or codec never converts stored data. To change representation, use an explicit supported physical migration into a separate empty namespace; see [migration restrictions](operations.md#physical-migration).

## Operational limits

- Fixed/manual APSE is stable under its documented functional contract. The [qualification page](qualification.md) reports functional support separately from workload performance; its S3 driver cases use a test transport, not AWS.
- Automatic background reorganization is disabled. Index and record reorganization require explicit authorization, budgets and transactional publication.
- Physical migration currently requires exclusive ownership and supports Memory and Disk. S3 migration is rejected because the driver does not establish distributed write exclusion.
- Destructive S3 garbage collection is unsupported. Shared ownership is not a stable concurrent shared-writer guarantee.
- Additional-field layouts can require complete record reads. Selective ranges are used only when the stored representation and authenticated metadata support them.
- DBM1, DBF1 and DBP1 remain the APSE Binary V1 format. Existing bytes are not silently reinterpreted or rewritten.

## Next steps

- [Configure and operate APSE](operations.md).
- [Read the APSE V1 format description](formats.md) (advanced).
- [Review measurements and open qualification limits](qualification.md).
- [Run the executable APSE example](../../examples/apse.ts) with `pnpm validate:docs:examples`.
