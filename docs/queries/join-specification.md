<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Native batched index joins

Core plans and executes joins without an ORM dependency. ORM relationship metadata translates to the same logical joins as explicit Core queries. The former `RelationLoader` execution API is removed; repository `relations` options build a join graph before the root read. A find with nested relations uses one captured query context.

## Core query model

```ts
const rows = await database.queryAll({
  collection: "diagrams",
  alias: "diagram",
  joins: [
    {
      type: "inner",
      source: "diagram",
      alias: "owner",
      collection: "users",
      keys: [{ source: "ownerId", target: "$id" }],
    },
    {
      type: "left",
      source: "diagram",
      alias: "comment",
      collection: "comments",
      keys: [{ source: "$id", target: "diagramId" }],
    },
  ],
  where: { type: "comparison", field: "owner.active", operator: "eq", value: true },
  joinBatchSize: 64,
  joinCacheEntries: 256,
  resultMode: "roots",
  orderBy: [{ field: "createdAt", direction: "DESC" }],
  limit: 20,
});
```

Fields without an alias refer to the driving collection. Qualified fields refer to the named entity binding; `$id` refers to the primary key. Join keys are equality pairs, not expressions. Multiple equality pairs from one source alias can use a composite index prefix, in any logical key order. Source and target scalar types must match. Primary, unique and nonunique secondary indexes are supported; the target needs an index whose leading fields match the equality keys. No join falls back to collection scanning or nested loops. New or changed secondary indexes must be committed before using them in a batched lookup.

`rows` is the default result mode and preserves row multiplication. `bindings` contains target records or nulls, and the document also exposes qualified scalar fields. `roots` groups the contiguous matches for each root in `matches`, without repeating the representative binding alongside the complete graph. `root-ids` streams distinct root IDs without retaining hydration matches and forbids ordering, projection and cursors; ORM `getCount()` uses this mode. Cursor pages with joins require `roots`.

Null and missing join keys never match, including null against null. An unmatched LEFT binding is null; its declared properties are null. An absent property on a matched record stays absent. A target-local `on` predicate participates in matching and preserves unmatched LEFT roots. A query `where` predicate filters completed rows. Consequently, filtering a child property can restrict the collection that is hydrated, as with an SQL join followed by WHERE.

## Typed ORM builders

```ts
const diagrams = await diagramRepository
  .createQueryBuilder("diagram")
  .innerJoinAndSelect("diagram.owner", "owner")
  .leftJoinAndSelect("diagram.comments", "comment")
  .leftJoinAndSelect("comment.author", "author")
  .where("owner.active", "eq", true)
  .andWhere("diagram.status", "eq", "published")
  .orderBy("diagram.createdAt", "DESC")
  .withJoinOptions({ batchSize: 64, cacheEntries: 256 })
  .limit(20)
  .getMany();
```

Builder methods return new builders. Alias types accumulate as joins are composed. Relationship paths and entity properties are checked at compile time, including properties on nested aliases, scalar comparison values and applicable comparison operators. Duplicate aliases are rejected. Decorated metadata remains the runtime authority for distinguishing relationships from other object properties.

`innerJoin` and `leftJoin` constrain results without attaching the relationship. Their `AndSelect` counterparts hydrate it. ManyToOne, OneToMany, both sides of OneToOne and both sides of ManyToMany are translated from metadata; ManyToMany produces an indexed junction stage followed by a target primary lookup. Junction aliases are reserved internally. Select each parent relationship before selecting a nested child if that graph should be reachable from the root.

Explicit joins between registered entities use indexed scalar properties:

```ts
const diagrams = await diagramRepository
  .createQueryBuilder("diagram")
  .innerJoin(User, "owner", "diagram.ownerId", "id")
  .where("owner.active", "eq", true)
  .getMany();
```

Explicit joins also accept an array of `{ source: "alias.property", target: "property" }` equality pairs as the third argument, for composite prefixes. Explicit joins filter and order roots; they do not invent a relationship property for hydration. `select` accepts root and qualified alias properties. Primary IDs and binding keys remain available internally. Selecting only root properties leaves selected relationships complete; specifying qualified properties narrows that alias's hydrated columns. Projections are result shaping, not authorization boundaries.

Hydration uses an identity map by collection and primary key and sets for collection membership. Roots and collection members are deduplicated. This can produce shared object references and cycles for self-referential graphs. `getOne`, `getMany` and `getPage` paginate distinct roots after the qualifying join matches have been assembled. Joined ordering chooses the first matching row under the requested order for each root, with primary ID as the deterministic tie breaker. Matches within a root follow the joined ordering as well. This definition also governs cursor continuation. Page lookahead retains complete related collections. Cursors bind the complete join definition and snapshot generation; a changed generation invalidates continuation under the existing cursor policy.

## Physical operators and resource policy

```mermaid
flowchart TD
  Snapshot[One captured snapshot and write overlay] --> Drive[Incremental driving access]
  Drive --> RootFilter[Root predicate pushdown]
  RootFilter --> Batch[Bounded rows and deduplicated key tuples]
  Batch --> Lookup[Union of indexed lookup ranges]
  Lookup --> Objects[Primary references and bounded object reads]
  Objects --> Groups[Match groups and bounded LRU cache]
  Groups --> Join[Emit INNER or LEFT rows]
  Join --> Next[Next join stage]
  Next --> Filter[Residual predicates]
  Filter --> Roots[Optional distinct root aggregation]
  Roots --> Order[Ordering and cursor continuation]
  Order --> Page[Root limit and projection]
  Page --> Hydrate[ORM identity map and relationship attachment]
```

Each B+Tree multi-lookup traverses only intersecting subtrees and visits each relevant page once for the union of lookup ranges. Secondary matches fetch primary references in windows of 64. Independent record object reads overlap in windows of at most eight, capped by the pending-operation limit; failures settle the window before releasing reservations. The shared query page cache applies to all stages. Join caches are query-local LRU maps of key tuples to matching rows, including negative results.

The default batch size is 64 (accepted range 1–4096), with earlier flushes when driving rows exceed a quarter of the query working budget. The cache defaults to 256 entries (accepted range 0–4096) and consumes at most one eighth of the query working budget per operator. Zero disables the record-group cache. Batches, match groups, roots, caches and object-read windows reserve memory through Core resource scopes. Limits are ceilings, not promises that any requested batch or root graph fits. Temporary memory is released on batch progression, iterator return, cancellation, failure and context close. No unbounded lookup concurrency is used.

The driving collection can scan if the query access policy permits it; target joins always require restricting indexed access. The planner retains driving order because it has no cardinality statistics. It pushes root-local AND terms to driving access and INNER target-local AND terms to matching, while retaining residual predicates. It does not reorder joins, move LEFT predicates unsafely, or push limits ahead of joins. Explain includes stages, source/target collections, index names, ordered key pairs, target ON filters, driving filters, batch/cache settings, operator hierarchy, sorts and materialization requirements.

When a plan requires a document, its immutable object is retrieved as a whole; entity field projection is applied after retrieval. Covered relational root and target paths can instead recover required values from encoded index entries and avoid document GETs. See [index coverage](../architecture/index-coverage.md) and [late materialization](../architecture/late-materialization.md) for the current proof and filtering rules. There is no join spill implementation: a batch's matches or a single complete root graph that exceeds the working budget fails with `ResourceExhaustedError`. Multiple to-many joins can multiply intermediate rows. Global ordering uses the existing bounded sort and optional spill store. These constraints are explicit trade-offs; reducing batch size can help a batch, while an oversized entity graph needs a smaller query or a larger configured budget.

## Consistency and locking

Every stage reads the same captured manifest and copied transaction writes through one `QueryContext`. Committed index entries shadowed by transaction updates/deletes are suppressed; matching pending records are merged into lookups. A concurrent commit cannot change any stage's view. Existing conservative predicate dependency validation remains active for transactions that query and subsequently write. Joined reads do not acquire implicit locks on roots or related records. A join combined with an explicit pessimistic query lock is rejected before record selection or lock acquisition. Mutation builders also reject joins.

The algorithm is shared by Memory, Disk and S3. Tests cover disk reopen and the S3 SDK transport fixture, and the S3 scenario is included in the existing opt-in live integration suite. No live AWS result is implied by transport tests. See [benchmark results and limitations](../engineering-reports/join-benchmarks-2026-12-02.md).
