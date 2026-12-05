<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Transaction context

Core callbacks receive Transaction; ORM callbacks receive a manager that creates transaction-bound repositories. Nest uses its context manager and injected proxies to resolve the active connection. Do not keep a callback repository for later work or return a live stream to consume after commit. Await every operation. Nested ORM transactions and Nest propagation are distinct mechanisms; use the integration appropriate to your application and follow [Nest transactions](../integrations/nestjs/transactions.md).

## Keep work within the callback

```ts
await orm.transaction(async (manager) => {
  const documents = manager.getRepository(Document);
  await documents.update("d1", { content: "Published", metadata: { reviewed: true } });
  const updated = await documents.findById("d1");
  console.log(updated?.content); // Published, before commit
});
```

This uses the document created by [Workspace](../examples/workspace.ts). Reads through `documents` include the pending update. A repository captured from `orm.getRepository` is not automatically the callback's repository; use `manager.getRepository` for every operation that belongs in the transaction. Consume any stream inside the callback and await it before returning. A later failure rolls back this update with the other staged writes.
