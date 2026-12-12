<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Frequently asked questions

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

## Does Duraxis need a database server?

The database engine runs inside Node.js. Disk uses a local directory; S3 uses an existing object-storage service. Applications still provision and operate their chosen storage.

## Can I use Core without decorators?

Yes. Define collections and documents directly. ORM and NestJS require legacy TypeScript decorator configuration.

## Can multiple processes use the same data?

Use [S3 persistence](../storage/amazon-s3.md) with shared ownership by default for ordinary hot reload and recovery from abrupt runtime termination. Concurrent shared writers remain experimental in the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per namespace. Disk provides exclusive ownership of one local database directory. Memory instances are independent.

## Is SQL supported?

Queries use declarative Core definitions or typed ORM builders. SQL strings, window functions and distributed query execution are outside the exposed API.

## What does a transaction roll back?

Staged database changes are discarded on failure before successful publication. External effects such as email are not transactional. An unknown publication response needs reconciliation, not an assumed rollback.

## Which package versions should I install?

Use compatible package dependency and peer ranges. Packages version independently; [compatibility](../reference/compatibility.md) records the published stable baseline and upgrade requirements.

## Can I run aggregation without fetching documents?

Eligible covered queries use index-only execution. Sparse fields, residual requirements and transaction-local schema changes can require document access. EXPLAIN and actual metrics make that decision inspectable.
