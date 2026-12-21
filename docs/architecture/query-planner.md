<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Query planning

## Storage-aware cost-based optimization

`QueryPlanningService` owns shared resolved configuration, the bounded statistics catalog,
collection mutation lifecycle and verified directory cache. Database and transaction queries,
pages, aggregates and EXPLAIN share the service. Official drivers advertise automatic cost
profiles through optional capabilities; custom drivers remain compatible with complete reads.

`RuleBasedPlanner.planCandidate()` constructs the same full execution pipeline for both
planners. `AccessPathEnumerator` enumerates existing primary, secondary, set and covering paths.
The compiler validates coverage, access policy, ordering, joins and complete logical requirements.
Statistics are advisory. Sparse row completeness is a schema/predicate proof. Reliable baseline
paths win equal or marginal estimated costs. Candidate/work/memory budgets bound exploration.

Primary and unique lookups and proven-empty access avoid enumeration and execution diagnostic
allocation. A narrow direct lookup still performs adaptive materialization. Planning is synchronous
and performs no storage reads. Access ranking supports cursor continuation, pending writes and
mandatory indexed access. Existing batched index joins retain their order and algorithm while
costing fan-out, target access, coverage, cache reuse and intermediate memory. Locking, protected
mutation selection and local schema changes retain Rule-Based access. Unsupported or uncertain
estimates have explicit fallbacks. Execution errors never trigger a query restart.

Field requirements distinguish returned fields from residual predicates, ordering/cursor fields,
JOIN keys, grouping and aggregate arguments for each alias. Entity coverage uses the same
proofs as relational index-only access. Combined retrieval retains index values and reads only
missing fields. Segmented records bind their directories to immutable references; selected
payload hashes and storage versions are verified independently. Complete reads remain available
when extra requests, format overhead, caches or wide projections make them cheaper.

Collection-aware summaries survive unrelated commits, decay with relevant mutations and age,
and refresh through bounded idle maintenance. A versioned advisory cache permits reuse after
restart without making statistics a correctness dependency. See
[configuration, lifecycle and diagnostics](../queries/optimization.md) for operational controls.

## Rule-Based baseline

Select useful access without hiding the resulting work.

## Decision and implementation

PredicateAnalyzer extracts constraints; AccessPathEnumerator considers primary, unique, compound-range and set paths. RuleBasedPlanner prioritizes restrictive indexed access, then complete coverage and compatible ordering. Residual predicates remain unless safely eliminated.

## Correctness, failure and cost

Plan selection is deterministic and does not depend on invented statistics. Coverage cannot omit relevant sparse rows. EXPLAIN exposes selected indexes, aggregate strategy, document requirements, sorting and materialization. Incorrect supplied aggregate plans are rejected against the logical query.

## Implementation evidence

- [Source](../../packages/core/src/query/planner/rule-based-planner.ts)
- [Tests](../../packages/core/src/__test__/query/query-planner.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)

## From predicate to executable pipeline

The planner first validates the logical query and analyzes equality and range constraints. It considers available indexes, including composite equality prefixes, and keeps residual predicates unless their removal is proven safe. A selective index can be preferable to a less selective covering one. Coverage requires the fields needed by filtering, grouping, projection, ordering and joins, as well as proof that relevant rows are present in the index.

The selected access path is compiled into operators in the same query context. Covered predicates can reject index candidates before document fetch; uncovered work uses bounded retrieval and a residual filter. A compatible index order can support streaming grouping or DISTINCT; otherwise resource-bounded hash state is needed. ORDER BY with LIMIT can use Top-K, while a boundary MIN/MAX optimization is valid only under its additional restrictions. [Physical execution](physical-execution.md) explains relational versus entity results, and [EXPLAIN](../queries/optimization.md) distinguishes a plan from actual measured execution.
