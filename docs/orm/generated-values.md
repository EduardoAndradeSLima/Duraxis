<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Generated values

`PrimaryGeneratedColumn("uuid")`, `"uuidv7"` and `"increment"` generate supported primary types. `CreateDateColumn` uses the engine clock and is immutable; `UpdateDateColumn` updates on writes. Defaults may be literals or supported declarative expressions such as `{ kind: "now" }`. JSON default objects are independently cloned for records. Explicit values remain subject to type and rule validation. Increment allocation is transactional and may conflict under contention; never infer gap-free business numbering from an identifier strategy.

## Generated fields in Workspace

```ts
@PrimaryGeneratedColumn("uuid") id!: string;
@CreateDateColumn() createdAt!: Date;
@UpdateDateColumn() updatedAt!: Date;
```

These declarations belong on the appropriate entities, rather than all on the same class: Workspace generates `Comment.id`, creates `Project.createdAt`, and updates `Document.updatedAt`. Insert a comment without an ID and use the returned entity or read it back to obtain its generated identifier. Use timestamps for lifecycle information, not as a substitute for conflict handling or globally gap-free ordering. Import the decorators from `@duraxis/orm` and register each entity as shown in the [model](../examples/workspace-model.ts).
