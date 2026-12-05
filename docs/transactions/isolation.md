<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Snapshots and isolation

An optimistic transaction captures its view and overlays inserts, updates and deletes. Queries, joins and aggregates share that view; committed entries shadowed by writes are excluded. Commit checks observed dependencies, written identities, catalog changes and active ownership. Predicate observation can conservatively conflict with a data-generation change. This is not a claim of unrestricted serializability or range locking. Pessimistic contexts capture their protected view after initial ownership acquisition; optional snapshot advancement has additional guards.

## Read your own writes

Inside a Core callback, insert a document and then read it through the same `tx`: `await tx.insertDocument("projects", { id: "p1", available: 3 })` followed by `await tx.getDocument("projects", "p1")` sees the inserted record. A transaction-bound query or aggregate also incorporates pending changes. Other transactions observe a published generation, not this private staged write.

After a concurrent commit, the original transaction does not simply replace its view with the newest state. Commit validation determines whether its observations remain compatible. Handle a conflict by starting a fresh business operation; see [optimistic concurrency](optimistic-concurrency.md). For a known contended identity, consider [pessimistic writes](pessimistic-concurrency.md).
