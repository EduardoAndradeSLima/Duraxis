<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Cursor pagination

Core queryPage and ORM getPage return rows/entities plus nextCursor. Cursor data is AES-256-GCM authenticated and encrypted, bound to query, namespace, generation and configured access scope. Use a stable keyring across instances/restarts when continuation must survive them. Joined entity pages paginate complete roots rather than cutting a to-many graph. Relational aggregation explicitly rejects cursors; use streaming or limit for raw results. Follow [cursor security](../operations/cursor-specification.md) for key rotation and lifetime.

## Continue a page

Keep the filtering and ordering identical when using the continuation. With the two users in the [Workspace fixture](../examples/workspace.ts), this returns `u1` followed by `u2`:

```ts
// Excerpt: `orm` and `User` are initialized by the Workspace fixture linked below.
const users = orm.getRepository(User);
const query = users.createQueryBuilder("user").orderBy("user.id", "ASC").limit(1);
const first = await query.getPage();
if (first.nextCursor) {
  const second = await query.cursor(first.nextCursor).getPage();
  console.log(first.items[0]?.id, second.items[0]?.id); // u1 u2
}
```

The primary key is unique, so this ordering provides a deterministic tie-breaker. If ordering by a non-unique field, add the primary key as the final order key. Return `nextCursor` to the client as an opaque value, and stop when it is absent. Do not change the query or infer authorization from possession of a cursor: verify the requesting user's access on every request. The page limit bounds each response; it does not reserve a snapshot indefinitely across arbitrary application operations. For early stream exit and iterator cleanup, see [streaming results](streaming.md).
