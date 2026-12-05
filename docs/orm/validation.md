<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Validation

Column constraints include string minLength/maxLength, number min/max/integer, required/nullability, defaults and immutability. Core applies the same rules to direct, ORM, generated and migration writes. It never truncates, rounds or clamps to satisfy a constraint. Foreign keys, unique indexes and final affected-schema checks also run in the transaction pipeline. Unsafe JSON shapes, unsupported values and resource violations fail explicitly. The [document validation specification](document-validation-specification.md) is the detailed admission contract.

## Validate at the boundary and in storage

Workspace declares `email` required and unique. An insert without a valid required value or a second user with the same email fails; handle the error at the service boundary and return a useful response. Input validation should also enforce business rules such as authorization and email format; a unique index does not authenticate the caller.

A composite index can support a common access pattern. Workspace declares `@Index("document_node", [{ property: "documentId", order: "ASC" }, { property: "nodeId", order: "ASC" }])` on `Comment`, enabling document-scoped node lookups. A composite index is not automatically a uniqueness constraint. Preserve the detailed type, size and JSON admission rules in the [validation specification](document-validation-specification.md); schema changes require reviewed migrations.
