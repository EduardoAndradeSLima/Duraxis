<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Repositories

`orm.getRepository(User)` provides insert, save, update, upsert, delete, find, findOne, findById, count, relations and createQueryBuilder. Use findById for identities and indexed predicates for selective reads. Repository count uses native aggregation when eligible. getCount on joined entity queries counts distinct root identities; native raw COUNT(*) counts joined rows. Get transaction-scoped repositories from the callback manager, not from a previously captured standalone repository. See [transactions](../transactions/transaction-context.md).

## Choosing an operation

The following methods use the repository's entity mapping. Obtain a repository from `orm.getRepository(User)` after initialization, or from the transaction callback manager when operations must share a transaction.

| Method                 | Input and behavior                                                                                                                  | Result and absent records                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `insert`               | A write input for a new record; generated/default fields may be omitted. Duplicate identities or unique values fail.                | The inserted entity.                                                          |
| `save`, `upsert`       | A write input with an identity updates or inserts; `save` delegates to `upsert`. Generated identities may be omitted when creating. | The persisted entity.                                                         |
| `update`, `updateById` | Primary identity and changes, plus optional mutation options.                                                                       | Mutation counts, including missing count; an absent identity is not inserted. |
| `delete`               | Primary identity and optional mutation options.                                                                                     | Mutation counts; a missing identity is reported through the result.           |
| `findById`             | Primary identity with optional relations, signal, lock and decryption settings.                                                     | One hydrated entity or `null`.                                                |
| `findOne`              | Find options including where, relations and ordering.                                                                               | The first matching entity or `null`.                                          |
| `find`                 | Find options including where, relations and pagination controls.                                                                    | A readonly array of hydrated entities, empty when none match.                 |
| `count`                | Find options.                                                                                                                       | A number of matching roots.                                                   |

### Experimental field decryption

Use entity property names in `decrypt`. In this example `cpf` maps to the stored field `personal_document`. Both queries return `id`, `name` and `cpf`. Authorize the caller before requesting plaintext.

```ts
import { randomBytes } from "node:crypto";
import { DuraxisDatabase } from "@duraxis/core";
import { Column, DuraxisORM, Entity, PrimaryColumn } from "@duraxis/orm";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

@Entity("readers")
class Reader {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string" }) name!: string;
  @Column({
    type: "string",
    name: "personal_document",
    encrypted: { mode: "randomized", keyId: "personal-data" },
  })
  cpf!: string;
}

const database = new DuraxisDatabase({
  storage: new MemoryStorageDriver(),
  encryption: { keys: { "personal-data": randomBytes(32) } },
});
const orm = new DuraxisORM({ database, entities: [Reader], schema: { mode: "create" } });
try {
  await orm.initialize();
  const readers = orm.getRepository(Reader);
  await readers.save({ id: "r1", name: "Ada", cpf: "test-id" });

  const summary = await readers.findById("r1");
  // Only id and name are loaded. Saving the name preserves the stored cpf.
  if (summary) {
    summary.name = "Grace";
    await readers.save(summary);
  }

  const byRepository = await readers.find({
    projection: ["name", "cpf"],
    decrypt: ["cpf"],
  });
  const byBuilder = await readers
    .createQueryBuilder("r")
    .select(["r.name", "r.cpf"])
    .decrypt(["r.cpf"])
    .getMany();
} finally {
  await orm.close();
}
```

`find`, `findOne`, `findById` and `findPage` accept `decrypt`. Pass `true` to decrypt all selected encrypted properties. Keep the same decryption request across cursor pages. Counts and existence checks skip decryption. The ORM omits absent and `undefined` properties from partial updates. Explicit `null` updates a nullable field.

This in-memory example uses a disposable key. For persistent databases, retain the keys used by existing records. Explicit decryption currently requires a single-collection entity query without joins. See [field encryption](./document-validation-specification.md#experimental-field-encryption) for key configuration, recovery and schema restrictions.

### Repository operations

This fragment uses the `User` class and initialized `orm` in [Duraxis Workspace](../examples/workspace.ts):

```ts
const users = orm.getRepository(User);
const created = await users.insert({ id: "u2", email: "second@example.com" });
const existing = await users.findById(created.id);
if (!existing) throw new Error("User was not found");
const update = await users.update(existing.id, { active: false });
console.log(update.modifiedCount); // 1
const deleted = await users.delete(existing.id);
console.log(deleted.deletedCount); // 1
```

Mutation selectors that do not have a supported indexed path raise `IndexRequiredError`. Validation, uniqueness, foreign-key, resource and transaction errors propagate. `returning` controls whether mutation results include IDs or entities; `maxAffectedRows` bounds affected work. For a multi-operation invariant, obtain `manager.getRepository(User)` inside `orm.transaction`, await every operation and use the transaction-bound repository only during the callback. The [generated reference](../reference/orm-api.md) records the precise options and return types.
