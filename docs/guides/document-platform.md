<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Build a document platform

Build a small collaboration backend that stores projects, documents and comments, loads tags, and counts comments by document node. The executable example requires the Core, ORM and Memory packages and a TypeScript project configured as described in [installation](../getting-started/installation.md).

## Build and verify Duraxis Workspace

Start from the [shared entity definitions](../examples/workspace-model.ts) and [executable workflow](../examples/workspace.ts). `User` owns projects through `Project.ownerId`; a project owns documents through `Document.projectId`; a comment references its document through `Comment.documentId`. The owning ManyToOne properties declare `RESTRICT` or `CASCADE`, while OneToMany properties name their inverse. Document–Tag uses a `workspace_document_tags` junction collection.

1. Initialize Core/ORM with the five entity classes and a driver factory. For the local fixture use a fresh Memory driver with schema create mode.
2. In one transaction insert user `u1`, project `p1`, document `d1`, tag `t1` and a comment at node `n1`. The email has a unique constraint; `document_node` is a composite `(documentId, nodeId)` index. Document metadata is a JSON column with an independent empty-object default.
3. Add the tag using `manager.getRepository(Document).relations("tags").add("d1", "t1")`. A transaction-scoped manager keeps all these changes in the same commit.
4. Retrieve `d1` with `{ relations: { tags: true, comments: true } }`; assert that the hydrated tag is `review` and the comment node is `n1`. A `leftJoinAndSelect` from project to documents demonstrates native joins and root hydration.
5. Group comments by node with the typed raw builder. For the seeded fixture, the result has `nodeId: "n1"` and `count: 1`. A raw projection can be streamed; a user query retrieves two cursor pages. The fixture also verifies default active status, generated comment identity and timestamps. The [analytics application](../examples/analytics.ts) exercises additional scores and native aggregation.
6. Use `updateMany({ documentId: "d1" }, { body: "Reviewed" }, { maxAffectedRows: 1 })` for the indexed batch update. The workflow asserts one modified record and reads it back. A deliberately failed transaction proves the inserted rollback user is absent.

The central write in this workflow uses the transaction manager for each repository, including the junction mutation:

```ts
await orm.transaction(async (manager) => {
  await manager.getRepository(User).insert({ id: "u1", email: "user@example.com" });
  await manager.getRepository(Project).insert({ id: "p1", ownerId: "u1", name: "Project" });
  await manager.getRepository(Document).insert({ id: "d1", projectId: "p1", content: "Draft" });
  await manager.getRepository(Tag).insert({ id: "t1", label: "review" });
  await manager.getRepository(Document).relations("tags").add("d1", "t1");
  await manager.getRepository(Comment).insert({ documentId: "d1", nodeId: "n1", body: "Review" });
});
```

Read the document with `findById("d1", { relations: { tags: true, comments: true } })`. The returned tag label is `review` and its comment belongs to `n1`; absence of the document produces `null`. The full workflow also demonstrates rollback and optimistic conflict handling.

Run `pnpm build` followed by `pnpm validate:docs:examples`; expected output includes `Duraxis Workspace example passed`. The fixtures use a generated UUID for the comment and make no assumption about its value. Always use the cursor returned by `getPage()`, never construct one manually. Use application authorization for ownership checks: foreign keys protect referential integrity, not access control.

For a durable deployment, choose Disk or S3, generate reviewed migrations and switch runtime schema mode to validate. Keep JSON columns for whole-value updates; scalar JSON path queries and JSON indexes are not supported. [Analytics](native-analytics.md) adds numeric scores and compares covered and document-producing query metrics.
