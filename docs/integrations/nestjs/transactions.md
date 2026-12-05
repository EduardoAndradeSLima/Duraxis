<p align="center">
  <img src="../../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Declarative transactions

Transactional supports REQUIRED, REQUIRES_NEW, SUPPORTS, MANDATORY, NOT_SUPPORTED and NEVER. NESTED, custom timeout and nondefault/nonsnapshot isolation are explicitly rejected. Method options override class options. Participating failures can mark rollback-only; noRollbackFor changes rollback classification, not arbitrary data errors or the validity of a physical context. Await repository calls and consume streamRaw before closure. Read-only contexts reject mutations. Mixed ORM/Nest transaction entry is rejected. Named connections and suspended-parent deadlock prevention retain their existing rules. See [the API reference](../../reference/nestjs-api.md).

## Define a service boundary

The HTTP example decorates write methods on an injected Nest provider:

```ts
@Transactional()
async create(value: unknown) {
  return this.users.insert(input(value));
}
```

`REQUIRED` participates in an existing transaction for that connection or starts one; `REQUIRES_NEW` starts a separate physical transaction, subject to the documented suspended-parent locking rules. `SUPPORTS`, `MANDATORY`, `NOT_SUPPORTED` and `NEVER` express other participation requirements. Use `@Transactional({ connectionName: "first", readOnly: true })` for a named read-only boundary; writes in that context fail. For nested calls, ensure the participating service is a managed provider and understand that a failure may mark the shared transaction rollback-only even if caught by a caller. Never assume a second connection participates in the first connection's transaction.

Consume raw streams before the decorated promise resolves. Test both success and rollback through injected repositories, and use [transaction errors](../../transactions/error-handling.md) to distinguish retryable conflict from an unknown publication outcome.
