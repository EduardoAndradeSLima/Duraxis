<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Typed persistence with ORM

The ORM adds metadata, entity mapping, repositories and typed query composition. It does not replace Core transaction or index execution. Use `createORM(config)` to initialize a configured runtime, retrieve repositories after initialization, and close the ORM in finally. Transaction callbacks receive an OrmTransactionManager whose repositories share one Core transaction. Follow the [standalone adoption path](../getting-started/standalone.md) for an executable application.

## From classes to persisted records

Define a decorated class, register it in the shared configuration, initialize the ORM, and obtain a repository. The repository maps typed inputs and results to a Core collection; Core still validates writes, maintains indexes and publishes transactions. The [standalone tutorial](../getting-started/standalone.md) shows installation and a complete lifecycle.

For a new local database use schema create mode. For an existing deployment apply reviewed migrations and initialize in validate mode. Always await initialization before handling requests and close the ORM on shutdown. Move on to [entities](entities.md), then [repositories](repositories.md) and [relationships](relationships.md). Use [Core](../getting-started/quick-start.md) directly where object mapping is unnecessary.
