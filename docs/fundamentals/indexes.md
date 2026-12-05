<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Index design

Primary indexes address record identities. Secondary indexes support unique/non-unique scalar or composite keys, with ASC/DESC directions. Define equality fields first, followed by grouping/range fields. For comment counts, `[documentId ASC, nodeId ASC]` lets equality on documentId leave nodeId groups contiguous.

A covering index must include every required predicate, grouping, projection and aggregate field, including join requirements. Complete row coverage must also hold: missing components are omitted from secondary indexes. Explicit nulls are encoded separately. The planner retains residual predicates unless their removal is proven correct.

Unique indexes validate uniqueness during writes and commit. Index changes publish atomically with documents. Use EXPLAIN and actual document-read metrics to verify the intended access path; [optimization](../queries/optimization.md) covers trade-offs.
