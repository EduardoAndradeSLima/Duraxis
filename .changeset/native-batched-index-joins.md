---
"@duraxis/core": minor
"@duraxis/orm": minor
"@duraxis/nestjs": minor
---

Add native batched index joins with composite-prefix lookup traversal, bounded record-read concurrency and caches, shared snapshots and transaction overlays, root graph pagination, and join-aware explain output.

ORM query builders accumulate typed entity aliases and support inner/left relationship joins, nested and multiple joins, joined filters/order/projections, and explicit indexed equality joins. Repository relations now execute through one Core join query. Remove the public RelationLoader execution API. QueryBuilder's alias generic and mutation builder interfaces change. Joined pessimistic locking and joined mutation builders are rejected. Missing target indexes and indexes unavailable in the captured snapshot are rejected instead of scanning.

NestJS transaction-aware repositories preserve the root alias and replay join methods and batch/cache options against the resolved transaction repository.

Share versioned decorator metadata between ESM and CommonJS exports so mixed-module entities can be discovered and joined by packaged applications.
