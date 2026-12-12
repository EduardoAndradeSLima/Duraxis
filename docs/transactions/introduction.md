<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Transactions

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Use database.transaction or orm.transaction to group business changes. A successful conditional head publication makes staged documents, catalog, indexes and metadata visible atomically. Exceptions discard staged changes before known publication. Core retries compatible commit preparation without rerunning arbitrary application callbacks. External network effects are outside this boundary; coordinate them with application idempotency. Start with the executable [Core transaction](../getting-started/quick-start.md).

## Commit related changes together

The [Workspace example](../examples/workspace.ts) creates the owner, project, document, tag and comment in one `orm.transaction` callback. Each repository comes from the callback's manager:

```ts
await orm.transaction(async (manager) => {
  await manager.getRepository(User).insert({ id: "u1", email: "user@example.com" });
  await manager.getRepository(Project).insert({ id: "p1", ownerId: "u1", name: "Project" });
});
```

When the callback completes and commit succeeds, both records become visible. Throwing before publication aborts the transaction: the example deliberately inserts another user and throws, then confirms the user is absent. Let errors propagate out of the callback when the entire operation must roll back. Core's `database.transaction` offers the same boundary around Core collection operations. Continue with [transaction context](transaction-context.md) and [snapshot visibility](isolation.md).
