<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Design philosophy

The engine owns consistency; the storage adapter owns physical object operations. ORM and NestJS add application ergonomics without becoming separate database engines. Conditional publication connects immutable data and indexes through one authoritative head.

Correctness takes priority over skipping I/O. An index-only path requires field coverage and complete row coverage. Unknown commit outcomes remain unknown until evidence resolves them. Resource limits fail explicitly rather than silently truncating aggregates.

Declarative query definitions describe fields, predicates and aggregates. There is no SQL parser or executable query-expression callback API. Migration transformations are trusted application code and serve a different purpose.

Public application APIs and extension APIs are separated in the [reference](../reference/README.md). Storage formats are validated implementation contracts, not an invitation to write objects outside the protocol.
