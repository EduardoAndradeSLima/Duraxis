<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Transactional migrations

MigrationRunner applies ordered artifacts, validates checksums and expected schema snapshots, runs a callback and records protected history in the same Core transaction. CLI loads filesystem artifacts; the engine has no dependency on ORM/Nest or file discovery. One successful migration remains committed if a later version fails. Read [workflow](workflow.md) before deploying changes and [the detailed runner contract](../reference/migrations-details.md) for rollback and baseline semantics.
