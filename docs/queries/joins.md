<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Native joins

INNER and LEFT equality joins require an indexed target key prefix. Core batches lookups and preserves root input order; ORM relation metadata compiles to these operators. INNER filters may push safe target predicates; LEFT ON predicates determine matches before null bindings. Multiple to-many joins multiply relational input rows. Entity getMany hydrates complete roots; raw aggregation consumes multiplied rows before hydration. Target caches and batches are bounded, while oversized match groups fail resource admission. Joined pessimistic selection locks are rejected. The [detailed join contract](join-specification.md) covers explicit keys, nested aliases and root pagination.
