# Product overview

# Your application. Your storage. Your database.

Duraxis is the stable, generally available embedded database framework for TypeScript and Node.js. A transactional engine runs in your Node.js process; pluggable storage decides where its data lives. A typed ORM, native queries, migrations and framework integration make those pieces one development model.

Choose Core when explicit document control fits the application. Choose ORM when domain entities and repositories make service code clearer. Choose NestJS when dependency injection and declarative transaction boundaries match the application architecture. Each path reaches the same engine.

Memory, Disk and Amazon S3 are stable backends. Memory supports isolated tests. Disk supports self-contained persistent applications with exclusive ownership. Amazon S3 supports one owning runtime per namespace, concurrent application transactions and conditional publication. Multi-instance operation is experimental and requires deliberate opt-in. They share an API contract while retaining distinct durability, authorization and recovery requirements.

[Start building](../docs/getting-started/introduction.md), [choose storage](../docs/storage/choosing-a-driver.md), or [inspect the architecture](architecture-page.md).
