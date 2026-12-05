<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Documents

Core document methods include `insertDocument`, `upsertDocument`, `updateDocument`, `deleteDocument` and `getDocument`. Transaction methods operate on the captured snapshot plus staged writes. `insertDocument` rejects an existing identity; upsert writes or replaces according to its documented mapping. Read and validate a record inside a transaction before applying a guarded business update.

Documents must satisfy schema types, constraints, generated/immutable rules and byte/depth budgets. Inputs are captured to prevent later caller mutation from changing an in-flight operation. JSON is stored using the existing JSON document encoding; Date columns are normalized using schema-aware access.

Use raw object-key operations only for deliberate low-level integrations. Application collections provide schema, index and relationship behavior. See [document admission](../orm/document-validation-specification.md).

## Insert and read

With the `projects` collection from [collections](collections.md), the Core example writes inside a transaction and reads the committed record:

```ts
await database.transaction(async (tx) => {
  await tx.insertDocument("projects", { id: "project-1", available: 3 });
});
const project = await database.getDocument("projects", "project-1");
console.log(project?.available); // 3
```

A missing record is returned as `null`; handle it before using its fields. Use `tx.updateDocument` or `tx.deleteDocument` inside another transaction, and await the transaction before reporting success. For related changes across collections, use a single callback and let errors propagate to abort it. See [transactions](../transactions/introduction.md).
