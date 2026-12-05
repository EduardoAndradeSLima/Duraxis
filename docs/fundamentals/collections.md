<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Collections

`database.defineCollection(definition)` installs a collection with fields, indexes, optional foreign keys and an additional-field policy. Primary columns use string, safe integer number, or Date identities. `$id` is the engine's query reference to an identifier; an ordinary entity primary property maps to it.

Define required and nullable independently. `required` controls omission; `nullable` controls explicit null. Composite secondary indexes omit a document if any component is missing. Required indexed fields therefore help prove complete row coverage.

Use migrations for versioned changes to existing collections. Collection, document and index roots publish together, and commit validates the final schema. See [schemas](schemas.md) and [indexes](indexes.md).

## Define a local collection

The [Core example](../examples/core.ts) creates a collection before inserting records:

```ts
await database.defineCollection({
  name: "projects",
  fields: {
    id: { type: "string", primary: true },
    available: { type: "number", required: true, integer: true, min: 0 },
  },
  indexes: [],
});
```

A project then needs a string identity and a nonnegative integer `available` value. Use this setup for a new database; use a reviewed migration when changing an existing deployed schema. Writes that violate the definition fail instead of being silently coerced. The [document guide](documents.md) shows the transaction boundary for writes.
