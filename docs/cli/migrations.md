<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Migration commands

Use migration:create for manual work, migration:generate for schema differences, migrate:status for history, migrate:check for artifact/snapshot validation, migrate:drift for managed-schema differences and migrate:up to apply. migrate:down requires --allow-destructive; to retains its target version when rolling back. migrate:baseline records a matching initial schema without replaying its up callback. Select named connections with --database. Memory is process-local and does not preserve history between CLI invocations. [The CLI registry](../../packages/cli/src/registry/command-registry.ts) is the exact command/option source.
