---
"@duraxis/core": minor
"@duraxis/orm": minor
"@duraxis/nestjs": minor
"@duraxis/cli": patch
---

Introduce index-aware update and delete mutations for single records, multiple records, primary-key lists, and heterogeneous batches.

- **Core:** Add `updateOne`, `updateMany`, `deleteOne`, `deleteMany`, `updateByIds`, `deleteByIds`, `updateBatch`, and `deleteBatch` transaction APIs. Support synchronous and asynchronous iterable inputs, indexed access-path enforcement, mutation explanations and metrics, affected-row limits, cancellation, configurable return values, and resource-bounded B+Tree batch processing. Integrate mutations with transaction locking, conflict detection, and referential integrity.
- **ORM:** Expose the new mutation methods through repositories and query builders. Support atomic batches and independently committed chunked batches, including partial-commit reporting through `ChunkMutationError`.
- **NestJS:** Make the new repository mutation methods and query-builder mutation execution transaction-aware, preserving write restrictions and transactional context handling.
- **CLI:** Replace unnecessary dynamic imports with static imports and explicit type imports, without changing the command-line interface.

**Breaking changes (`@duraxis/orm`):** `Repository.update(id, changes)` now returns `RepositoryMutationResult<TEntity>` instead of the updated entity. `Repository.delete(id)` now returns `RepositoryMutationResult<TEntity>` instead of a boolean. Consumers must inspect result counts such as `modifiedCount` or `deletedCount`, or request returned entities explicitly.
