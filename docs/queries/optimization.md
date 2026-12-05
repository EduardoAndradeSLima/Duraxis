<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Query optimization

Start with restrictive predicates and an index whose equality prefix matches them. Add required grouping/projection fields when a covering key is appropriate; the planner does not blindly prefer coverage over restriction. Sparse indexes must prove relevant row coverage. Input order enables streaming grouping/deduplication. A single eligible MIN/MAX terminates at the first qualifying non-null boundary; mixed aggregates share a full traversal. Late materialization evaluates covered predicates before fetching surviving documents. EXPLAIN describes eligibility and strategy; actual metrics report entries, nodes, document reads, logical storage bytes, groups and accounted memory. Ambiguous legacy UTF-8 keys and transaction-local schema changes can require document validation. See [storage efficiency](../performance/storage-efficiency.md).
