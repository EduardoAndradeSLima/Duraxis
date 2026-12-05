<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Framework capabilities

Duraxis provides document collections; string, number, boolean, date and JSON columns; primary/secondary, composite and unique indexes; optimistic and pessimistic write transactions; native indexed INNER/LEFT joins; global and grouped aggregates; typed raw aliases; streaming; bounded batch mutations; transactional schema migrations; CLI initialization and diagnostics; and NestJS repository injection.

Aggregate functions are COUNT, COUNT DISTINCT, SUM, AVG, MIN and MAX. GROUP BY, HAVING, DISTINCT, ordering and limits operate on relational records without entity hydration. Coverage proofs enable index-only access; ordered grouping retains the active group and hash grouping uses budgeted state.

The framework includes record ownership, leases/fencing, outcome reconciliation, integrity tools, local recovery and resource governance. These mechanisms have distinct [driver requirements](../storage/choosing-a-driver.md). No distributed query execution, SQL parsing, window functions or materialized views are exposed.

The machine-readable [capability catalog](../../website-context/capabilities.json) supplies implementation and source references for public claims.
