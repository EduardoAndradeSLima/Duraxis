<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Resource budgets

DuraxisDatabaseOptions.resources overrides positive integer defaults. Limits cover document/storage-read bytes, query and transaction memory, writes, results, predicates, snapshots, iterators, locks, pending operations and deadlines. Current defaults live in DEFAULT_RESOURCE_LIMITS; see the generated Core reference rather than duplicating a mutable numeric table. ResourceExhaustedError is an explicit failure. Accounted working memory is not V8 heap/RSS, and a streaming API does not bound transaction write staging.

## Set and verify limits

Start from `DEFAULT_RESOURCE_LIMITS` in the [Core API](../reference/core-api.md) and override only the `resources` options justified by the deployment. Exercise representative query cardinality, concurrent transactions, document sizes and migration batches. Set alerting for `ResourceExhaustedError` and observed peak working memory; compare this accounted value with process heap and RSS separately.

When a query fails, identify whether the exhausted budget is results, working memory, storage reads or another scope. Add a selective index, reduce page or batch size, or deliberately adjust the relevant limit after measuring available capacity. Do not catch exhaustion and present an incomplete aggregate as a successful result. Streaming output can still have upstream join, sort, hash-group or pending-write state.
