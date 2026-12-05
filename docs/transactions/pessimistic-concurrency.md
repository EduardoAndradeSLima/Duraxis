<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Pessimistic writes

Pass `{ concurrency: TransactionConcurrency.PESSIMISTIC_WRITE }` to a Core/ORM transaction. Identity reads and writes acquire automatic record ownership. Explicit lockRecord and transaction-bound query locking also exist. WAIT uses bounded waits and Wait-Die ordering; NOWAIT fails promptly; SKIP_LOCKED supports selection semantics rather than point locking.

Acquire a known inventory/reservation identity, validate availability and update within that protected context. Locks cover identities, including absence, not all future records matching a predicate. Read [distributed ownership](distributed-concurrency.md) before changing lease recovery settings.

## Protect capacity

The [reservation example](../examples/reservations.ts) starts with one available unit. Each concurrent request uses this transaction boundary:

```ts
return database.transaction(
  async (tx) => {
    const record = await tx.getDocument("capacity", "room");
    if (!record || typeof record.available !== "number") throw new Error("Capacity missing");
    if (record.available < 1) return false;
    await tx.updateDocument("capacity", "room", { available: record.available - 1 });
    return true;
  },
  { concurrency: TransactionConcurrency.PESSIMISTIC_WRITE },
);
```

The identity read acquires ownership before the capacity check. The fixture runs two contenders and asserts exactly one successful reservation and a final capacity of zero. A rejected contender must be handled as an error; do not assume all contention resolves as `false`. An explicit `await tx.lockRecord("capacity", "room")` is available for point ownership inside a transaction; acquire it before dependent decisions. Point locks do not protect an arbitrary predicate range. Choose WAIT or NOWAIT according to the request's contention policy, and use SKIP_LOCKED only with supported selection operations.
