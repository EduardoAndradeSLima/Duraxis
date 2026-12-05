<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Columns

`@Column({ type, required, nullable, ...constraints })` describes storage rather than inferring every rule from a TypeScript annotation. `@PrimaryColumn({ type })` supplies an explicit identity. A nullable TypeScript type should agree with nullable schema settings. Use immutable columns for values that must not change after insertion. Column definitions also accept defaults, generated strategies and update rules under their specialized restrictions. The [API reference](../reference/orm-api.md) lists exact option types.

## Required, nullable and default values

`required` controls whether a value must be present; `nullable` controls whether an explicit `null` is allowed. Model both in the TypeScript property and schema. A default supplies a value when the input omits it; it does not make an invalid supplied value valid. Review [validation](validation.md) when accepting untrusted input.

Workspace's `Document` uses scalar content and a JSON metadata value:

```ts
@Column({ type: "string", required: true }) content!: string;
@Column({ type: "json", default: {} }) metadata!: object;
```

Each new document gets its own empty metadata object. Update JSON as a whole value, as shown in [Workspace](../examples/workspace.ts); JSON paths are not scalar indexes. Choose supported types and constraints deliberately, and generate a migration when the deployed schema changes. Entity properties may be optional in TypeScript when a generated value or default permits omission on input; the persisted schema remains the authoritative constraint.
