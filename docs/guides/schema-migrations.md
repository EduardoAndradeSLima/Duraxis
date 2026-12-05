<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Evolve an application schema

Deploy reviewed changes with reproducible history.

## Scenario and requirements

An existing users collection needs a new field without losing existing records or drifting entity/schema metadata.

## Architecture and configuration

Use versioned CLI migrations and runtime validate mode. Start from the [working migration application](../examples/migration.ts) and [shared configuration](../fundamentals/configuration.md).

## Implementation walkthrough

Generate a migration from the new schema, review its plan and implement a trusted transform when existing records need a value. Run migrate:check, migrate:diff and migrate:up against a backup-tested deployment. The executable migration example demonstrates the programmatic transaction/history path.

Inspect resulting history and application validation before allowing incompatible writers to restart.

## Operation and verification

Each migration is one transaction, not an external unbounded data job. Preserve artifact identity; a destructive down migration cannot reconstruct discarded values.

Use [queries](../queries/introduction.md), [transaction errors](../transactions/error-handling.md) and [deployment controls](../operations/deployment.md) when extending this scenario. These guides describe implementation choices, not existing customer deployments.

## Verify existing data survives evolution

The [executable migration application](../examples/migration.ts) applies an initial users schema, inserts `user-1`, then applies a second version adding the `active` field. It asserts that the existing user remains readable after the second migration. Compile it using the [installation settings](../getting-started/installation.md) and run it with Node; expected output is `Migration example passed`.

The example uses Memory for a single process. Persisted deployments use immutable migration artifacts and should use the CLI loader's documented checksum identity. Back up before destructive changes and coordinate incompatible writers.
