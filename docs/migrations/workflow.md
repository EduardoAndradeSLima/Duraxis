<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Migration workflow

Initialize with migrations enabled, define entities, run migration:generate, inspect generated artifacts, then migrate:check and migrate:up against the intended connection. Keep executable historical artifacts and snapshots immutable. Deploy with runtime schema validation. Incompatible changes require coordinated writer shutdown or staged application/schema releases; migrations do not supply online DDL coordination. Never run a second Disk owner alongside the application. The [CLI command guide](../cli/migrations.md) describes baseline and explicit destructive rollback.

## Verify a second version against existing data

The isolated [CLI lifecycle fixture](../../scripts/fixtures/migration-smoke.mjs) initializes a local project, generates and applies an initial users migration, closes Disk ownership, inserts an existing record, adds an optional field, generates and applies the second migration, and verifies history and the earlier record. It also verifies the compiled JavaScript loader and supported rollback. Run `pnpm validate:docs:examples` after a workspace build to execute that fixture in a temporary directory without installing packages or contacting AWS.

For your application, inspect the generated files and snapshots before `migrate:up`; run `migrate:check` and `migrate:status --json` to verify the chain. A required field that lacks a valid default needs an explicit transformation. Each version is one transaction, so stage a schema compatible with every `put` during a backfill and budget the pending writes. Generated rollback cannot reconstruct discarded data; destructive rollback requires explicit confirmation and a tested backup. See [migration artifacts](artifacts.md) and [CLI initialization](../cli/initialization.md).
