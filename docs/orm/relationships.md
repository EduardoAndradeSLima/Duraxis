<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Relationships

ManyToOne names an explicit foreign-key property; OneToMany names its inverse property. OneToOne distinguishes owning options from an inverse selector. ManyToMany uses a JoinTable on one owner. All entities in the relationship graph must be registered.

```ts
@ManyToOne(() => User, { foreignKey: "userId", onDelete: "RESTRICT" })
user!: User;
```

This member belongs inside a registered entity with a matching `userId` column and referenced User primary type. Referential actions are enforced by Core. Use CASCADE or SET_NULL only when their effect matches the domain and schema allows it. Explicit joins and nested hydration compile into the same Core operators; see [join semantics](../queries/joins.md).

## Model ownership and load explicitly

The [Workspace model](../examples/workspace-model.ts) defines `Project.ownerId` as a required string and maps `Project.owner` using `@ManyToOne(() => User, { foreignKey: "ownerId", onDelete: "RESTRICT" })`. `User.projects` uses `@OneToMany(() => Project, project => project.owner)` as the inverse. Register both entity classes with the ORM; the property types and primary identifier types must agree.

`Document.projectId` is the owning side of the project–document relationship and specifies `CASCADE`. A `Comment` owns `documentId`, and its composite `document_node` index starts with that key. A document's `tags` uses `@JoinTable` with explicit document and tag columns; the inverse `Tag.documents` uses `@ManyToMany` without another join table. The ORM maps relationship metadata into Core foreign keys and indexes; target lookup prefixes must be indexed.

With the initialized `orm` in [Workspace](../examples/workspace.ts):

```ts
const documents = orm.getRepository(Document);
await documents.relations("tags").add("d1", "t1");
const document = await documents.findById("d1", {
  relations: { tags: true, comments: true },
});
console.log(document?.tags?.[0]?.label); // review
```

The fixture inserts both endpoint records before adding the junction row. `findById` returns `null` if the document is missing. Relations are not loaded unless requested. `RESTRICT` rejects deletion of a referenced owner; `CASCADE` applies the configured dependent deletion; `SET_NULL` requires a nullable foreign-key field. These actions are database integrity rules, not application authorization. Relationship loading and mutations use the active transaction when the repository came from its callback manager.
