<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Framework capabilities

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Duraxis provides document collections; string, number, boolean, date and JSON columns; primary/secondary, composite and unique indexes; optimistic and pessimistic write transactions; native indexed INNER/LEFT joins; global and grouped aggregates; typed raw aliases; streaming; bounded batch mutations; transactional schema migrations; CLI initialization and diagnostics; and NestJS repository injection.

Aggregate functions are COUNT, COUNT DISTINCT, SUM, AVG, MIN and MAX. GROUP BY, HAVING, DISTINCT, ordering and limits operate on relational records without entity hydration. Coverage proofs enable index-only access; ordered grouping retains the active group and hash grouping uses budgeted state.

The framework includes record ownership, leases/fencing, outcome reconciliation, integrity tools, local recovery and resource governance. These mechanisms have distinct [driver requirements](../storage/choosing-a-driver.md). No distributed query execution, SQL parsing, window functions or materialized views are exposed.

The machine-readable [capability catalog](../../website-context/capabilities.json) supplies implementation and source references for public claims.
