<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Schema lifecycle

ORM supports `create`, `validate` and `validate-managed`. Creation initializes missing structures; validation checks mappings; managed validation also checks unexpected indexes on managed collections. None applies a migration automatically.

With `migrations` enabled, shared configuration implies validation rather than creation. Run migrations before starting the application. Core `alterCollection` and catalog changes can participate in a transaction, including data transformations, but the migration runner adds version order, checksums, expected snapshots and history.

Validation stages affected records and may consume transaction memory. Budget large changes and coordinate incompatible writers. See [schema evolution architecture](../architecture/schema-evolution.md).
