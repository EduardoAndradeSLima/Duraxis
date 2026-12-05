<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Rule-based query planner

Select useful access without hiding the resulting work.

## Decision and implementation

PredicateAnalyzer extracts constraints; AccessPathEnumerator considers primary, unique, compound-range and set paths. RuleBasedPlanner prioritizes restrictive indexed access, then complete coverage and compatible ordering. Residual predicates remain unless safely eliminated.

## Correctness, failure and cost

Plan selection is deterministic and does not depend on invented statistics. Coverage cannot omit relevant sparse rows. EXPLAIN exposes selected indexes, aggregate strategy, document requirements, sorting and materialization. Incorrect supplied aggregate plans are rejected against the logical query.

## Implementation evidence

- [Source](../../packages/core/src/query/planner/rule-based-planner.ts)
- [Tests](../../packages/core/src/__test__/query-planner.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)

## From predicate to executable pipeline

The planner first validates the logical query and analyzes equality and range constraints. It considers available indexes, including composite equality prefixes, and keeps residual predicates unless their removal is proven safe. A selective index can be preferable to a less selective covering one. Coverage requires the fields needed by filtering, grouping, projection, ordering and joins, as well as proof that relevant rows are present in the index.

The selected access path is compiled into operators in the same query context. Covered predicates can reject index candidates before document fetch; uncovered work uses bounded retrieval and a residual filter. A compatible index order can support streaming grouping or DISTINCT; otherwise resource-bounded hash state is needed. ORDER BY with LIMIT can use Top-K, while a boundary MIN/MAX optimization is valid only under its additional restrictions. [Physical execution](physical-execution.md) explains relational versus entity results, and [EXPLAIN](../queries/optimization.md) distinguishes a plan from actual measured execution.
