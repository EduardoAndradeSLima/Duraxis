<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Query Builder

Create a builder from a repository and give it a root alias. `where`, `andWhere`, `orWhere`, grouped predicates, joins, ordering, projection and limit return independent builders. Object select and aggregate methods produce inferred raw aliases; array select keeps entity-oriented projection.

```ts
const counts = repository
  .createQueryBuilder("comment")
  .select({ nodeId: "comment.nodeId" })
  .count("*", "count")
  .where("comment.documentId", "eq", documentId)
  .groupBy(["comment.nodeId"]);
const rows = await counts.orderBy("count", "DESC").limit(10).getRawMany();
```

Here repository maps the Comment entity in the [standalone example](../examples/standalone.ts), and documentId is a string. Result fields are nodeId: string | null and count: number. Numeric aggregates accept numeric paths. See [the method reference](../reference/orm-api.md).
