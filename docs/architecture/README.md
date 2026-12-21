<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Architecture

Follow each subsystem from its public responsibilities to its implementation, guarantees and failure boundaries. Specialized pages retain their stable paths and provide focused detail on individual mechanisms.

- **Foundations:** [overview](overview.md), [package boundaries](package-boundaries.md), [storage contract](storage-contract.md), [physical formats](physical-formats.md), [engine and codec composition](physical-storage-strategies.md) and the [experimental APSE engine](apse/README.md).
- **Indexes and queries:** [index engine](index-engines.md), [copy-on-write B+Tree](bplus-tree.md), [query planner](query-planner.md), [physical execution](physical-execution.md), [native joins](batched-joins.md) and [aggregation](aggregation-engine.md). Supporting details explain [coverage](index-coverage.md), [late materialization](late-materialization.md) and [bounded execution](bounded-execution.md).
- **Transactions and coordination:** [transaction lifecycle](transaction-engine.md), [distributed ownership](distributed-locks.md), [snapshots](snapshots.md), [Control Head](control-head.md), [conditional publication](conditional-publication.md), [conflict detection](conflict-detection.md) and [leases and fencing](leases-fencing.md).
- **Operation and safety:** [recovery](recovery.md), [garbage collection](garbage-collection.md), [schema evolution](schema-evolution.md), [resource management](resource-management.md) and [security](security-architecture.md).

The longer [engine specification](engine-specification.md), [join contract](../queries/join-specification.md) and [distributed coordination specification](../transactions/distributed-specification.md) remain authoritative for their detailed algorithms and edge cases.
