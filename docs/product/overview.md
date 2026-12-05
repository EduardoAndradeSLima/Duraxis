<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Duraxis: Embedded Database Framework

**Your application. Your storage. Your database.**

Duraxis is the embedded database framework for TypeScript. Its transactional engine, typed ORM, native query execution, schema migrations and pluggable storage work together inside Node.js applications. Choose a persistence architecture without operating a dedicated database server for the Duraxis engine.

Applications use Core directly, standalone repositories, or injected NestJS services. All three paths share the same transaction and query infrastructure. Memory supports isolated tests; Disk provides persistent local storage with exclusive database ownership; S3 supports cooperating writers through conditional publication.

Start with [installation](../getting-started/installation.md), then choose [Core](../getting-started/quick-start.md), [ORM](../getting-started/standalone.md), or [NestJS](../getting-started/nestjs.md). Review [compatibility](../reference/compatibility.md) when selecting package versions and [driver selection](../storage/choosing-a-driver.md) when deploying.
