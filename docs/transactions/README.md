<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Transactions

Choose a topic to move from application decisions to the corresponding implementation and operating contract.

- [Transactions](introduction.md): Publish related database changes as one visible state.
- [Transaction context](transaction-context.md): Use repositories and iterators within the physical transaction that owns them.
- [Snapshots and isolation](isolation.md): Read a coherent committed generation plus your own pending writes.
- [Optimistic concurrency](optimistic-concurrency.md): Allow independent updates while validating observed dependencies.
- [Pessimistic writes](pessimistic-concurrency.md): Protect record identities before using them in guarded updates.
- [Distributed ownership](distributed-concurrency.md): Coordinate cooperating object-storage writers through one conditional control head.
- [Transaction errors](error-handling.md): Choose recovery actions from observed outcomes.
