<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Duraxis: Embedded Database Framework

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

**Your application. Your storage. Your database.**

Duraxis is the embedded database framework for TypeScript. Its transactional engine, typed ORM, native query execution, schema migrations and pluggable storage work together inside Node.js applications. Choose a persistence architecture without operating a dedicated database server for the Duraxis engine.

Applications use Core directly, standalone repositories, or injected NestJS services. All three paths share the same transaction and query infrastructure. Memory supports isolated tests; Disk provides persistent local storage with exclusive database ownership; S3 supports cooperating writers through conditional publication.

Start with [installation](../getting-started/installation.md), then choose [Core](../getting-started/quick-start.md), [ORM](../getting-started/standalone.md), or [NestJS](../getting-started/nestjs.md). Review [compatibility](../reference/compatibility.md) when selecting package versions and [driver selection](../storage/choosing-a-driver.md) when deploying.
