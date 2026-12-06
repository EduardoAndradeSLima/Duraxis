<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Frequently asked questions

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to one owning runtime per encoded namespace, with concurrent requests and transactions. Shared-engine topology is experimental (`experimentalMultiRuntime: true`) and uses the same stable V1 storage representation. Destructive S3 GC is unavailable regardless of configuration. A crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

## Does Duraxis need a database server?

The database engine runs inside Node.js. Disk uses a local directory; S3 uses an existing object-storage service. Applications still provision and operate their chosen storage.

## Can I use Core without decorators?

Yes. Define collections and documents directly. ORM and NestJS require legacy TypeScript decorator configuration.

## Can multiple processes use the same data?

Use [S3 persistence](../storage/amazon-s3.md) with one owning runtime per namespace. Multiple engine instances require explicit experimental opt-in in the same stable V1 storage representation; this is not a stable distributed database topology. Disk provides exclusive ownership of one local database directory. Memory instances are independent.

## Is SQL supported?

Queries use declarative Core definitions or typed ORM builders. SQL strings, window functions and distributed query execution are outside the exposed API.

## What does a transaction roll back?

Staged database changes are discarded on failure before successful publication. External effects such as email are not transactional. An unknown publication response needs reconciliation, not an assumed rollback.

## Which package versions should I install?

Use compatible package dependency and peer ranges. Packages version independently; [compatibility](../reference/compatibility.md) records the published stable baseline and upgrade requirements.

## Can I run aggregation without fetching documents?

Eligible covered queries use index-only execution. Sparse fields, residual requirements and transaction-local schema changes can require document access. EXPLAIN and actual metrics make that decision inspectable.
