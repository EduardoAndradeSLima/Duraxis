<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Repository mutations

Use updateOne/deleteOne for selectors expected to identify at most one record. Native updateMany/deleteMany and by-ID/batch methods require supported indexed access; an unindexed mutation selector raises IndexRequiredError. Options include maxAffectedRows, returning, signal and locking. returning controls none, IDs or mapped entities. Atomic mode shares a transaction; independent chunked repository operations commit each chunk and cannot be used as a partial commit inside a Core transaction. Selectors overlapping the same identity can be rejected. See [batch operations](../queries/batch-operations.md).

`update(id, patch)` is a partial update: omitted properties keep their stored values. It does not mean “replace this document with only the supplied properties.” If your application needs replacement semantics, read, validate and write the complete document within a transaction.

```ts
// Excerpt: `users` is the initialized User repository from the standalone ORM guide.
await users.insert({ id: "u1", email: "one@example.com", active: true });
await users.update("u1", { email: "new@example.com" });
const saved = await users.findById("u1");
console.log(saved?.email, saved?.active); // new@example.com true
```

The complete [standalone ORM example](../getting-started/standalone.md) shows repository setup and cleanup. Required fields and validation still apply to the resulting document; an invalid patch rejects without publishing a partial record.

## Bound a batch

With the Workspace comment index beginning with `documentId`, a service can update matching comments and cap the work:

```ts
const result = await orm
  .getRepository(Comment)
  .updateMany({ documentId: "d1" }, { body: "Reviewed" }, { maxAffectedRows: 1 });
console.log(result.modifiedCount); // 1 in the Workspace fixture
```

An unindexed selector is rejected rather than silently scanning the collection. Set a limit suitable for the request and handle a limit or validation failure as an unsuccessful operation, not as a partially successful update. Use a transaction-scoped repository to combine atomic changes with other writes. Chunked execution is appropriate only when independent chunk commits and their recovery are acceptable; earlier chunks can remain committed if a later chunk fails. See [batch operations](../queries/batch-operations.md) for the available policies and result shapes.
