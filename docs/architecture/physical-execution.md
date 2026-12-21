<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Physical execution

Compose access, relational work and result semantics on one context.

## Decision and implementation

PlanCompiler builds existing access/filter/join operators. QueryExecutor separates entity-root hydration from relational aggregation. WHERE operates on relational bindings; aggregation precedes HAVING, DISTINCT, ordering and limit.

## Correctness, failure and cost

A limit cannot discard residual candidates or joined rows before a proven equivalent stage. Declared scalar types guide comparisons. Validation, cancellation and resource ownership persist through all stages, and iterators close deterministically on early return.

## Implementation evidence

- [Source](../../packages/core/src/query/executor/query-executor.ts)
- [Tests](../../packages/core/src/__test__/query/query-engine.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)

## Result semantics

```mermaid
flowchart TD
  Access[Validated access path] --> Joins[Native joins]
  Joins --> Where[Residual WHERE]
  Where --> Model[Result model]
  Model --> Entity[Complete entity roots]
  Entity --> Page[Entity ordering and cursor page]
  Page --> Hydrate[Hydrated entities]
  Model --> Aggregate[Relational grouping or global aggregation]
  Aggregate --> Having[HAVING and alias projection]
  Having --> Distinct[DISTINCT]
  Distinct --> Order[Relational sort or Top-K]
  Order --> Limit[LIMIT and raw records]
```

Field-only raw selections use projection without aggregate state. Index-covered filtering, boundary termination and other physical transformations move work only when they preserve the selected result semantics.
