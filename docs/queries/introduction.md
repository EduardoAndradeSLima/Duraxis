<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Native queries

Core accepts serializable LogicalQuery/AggregateQuery definitions. ORM composes the same operations through immutable typed builders. Entity queries yield QueryRows or hydrated entities; relational queries yield selected alias records. Access, joins and residual WHERE precede aggregation, HAVING, projection, DISTINCT, ordering and limit. Choose the result model deliberately: entity root counting and relational row counting have different semantics.

## A progression from entity reads to native results

The [Workspace fixture](../examples/workspace.ts) inserts a project `p1`, document `d1` and comment on node `n1`. A basic repository read returns a hydrated entity or null:

```ts
const document = await orm.getRepository(Document).findById("d1");
console.log(document?.content); // Draft
```

Use a builder when the query needs aliases or composition. This example selects matching projects and hydrates their documents:

```ts
const project = await orm
  .getRepository(Project)
  .createQueryBuilder("project")
  .leftJoinAndSelect("project.documents", "document")
  .where("project.id", "eq", "p1")
  .getOne();
console.log(project?.documents?.[0]?.id); // d1
```

Entity results preserve root identity and `getCount()` counts distinct roots. Raw aggregate queries instead consume relational rows before hydration. In the same fixture, selecting `comment.nodeId`, filtering `documentId = "d1"` and counting grouped rows produces `{ nodeId: "n1", count: 1 }`. Multiple to-many joins multiply raw input rows. The Workspace example executes that query and streams a raw projection.

Continue with [filtering](filtering.md), [sorting](sorting.md), [pagination](pagination.md), [projections](projections.md), [joins](joins.md), [aggregation](aggregations.md) and [streaming](streaming.md). Use [EXPLAIN and metrics](optimization.md) after defining the correct query semantics; actual document reads are execution metrics, while index-only eligibility is a planner conclusion.
