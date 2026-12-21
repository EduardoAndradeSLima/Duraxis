<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# CLI schema migrations

Use the CLI when you want repeatable schema changes and migration history managed with the application configuration. Start with the [migration workflow](../migrations/workflow.md) to understand artifact review and compatibility before opening a persistent database.

## Commands in the current registry

The [command registry](../../packages/cli/src/registry/command-registry.ts) is authoritative. Migration commands currently include:

| Command                                             | Purpose                                          | Important boundary                                           |
| --------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------ |
| `migration:create <name>`                           | Create a manual artifact.                        | Review executable migration code.                            |
| `migration:generate <name> [--allow-destructive]`   | Generate a schema difference.                    | Inspect generated up/down behavior before use.               |
| `migration:snapshot --schema <path>`                | Save expected schema state.                      | Keep snapshots with reviewed migration history.              |
| `migration:remove --yes`                            | Remove the latest unpublished migration.         | Does not remove an applied migration.                        |
| `migration:baseline <name> --yes`                   | Adopt a matching existing schema without replay. | Verify the actual persisted schema first.                    |
| `migrate:diff [--persisted]`                        | Compare desired and persisted schema.            | Read-only comparison.                                        |
| `migrate:check [--offline]`                         | Validate artifacts and migration integrity.      | Offline mode avoids opening the configured database.         |
| `migrate:status`                                    | Show applied history.                            | Use `--json` for machine-readable output.                    |
| `migrate:up [--steps N] [--to VERSION] [--dry-run]` | Apply pending migrations.                        | Stop the application first when Disk ownership is exclusive. |
| `migrate:down [--steps N] [--to VERSION] --yes`     | Roll back to a retained target version.          | Review data effects and take a verified backup first.        |

There is no `migrate:drift` command in the current registry; use `migrate:diff` for schema comparison. `--dry-run` is supported by `migrate:up`. Select named connections with `--database` where the registry permits it. Memory storage is process-local and cannot provide migration history across separate CLI invocations.

## Apply a reviewed additive change

The verified [Disk migration fixture](../migrations/workflow.md#verify-a-second-version-against-existing-data) creates an initial user migration, closes Disk, inserts an existing record, adds an optional field, applies a second migration, and confirms the original record remains readable. Run `pnpm validate:docs:examples` after a workspace build to execute it in a temporary directory without installing packages or contacting AWS.

For a real project, inspect generated artifacts and snapshots, run `migrate:diff`, then `migrate:up --dry-run` before applying. Take and test a backup before a destructive change. A required field without a valid default needs an explicit data transformation; generated rollback cannot reconstruct discarded values. Migrations provide transactional publication, not online DDL coordination or multi-version writer compatibility.

See [initialization and migration setup](initialization.md), [migration artifacts](../migrations/artifacts.md), [deployment ownership](../operations/deployment.md) and the [CLI API reference](../reference/cli-api.md).
