<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/cli

Project initialization, configuration, diagnostics, generators, dependency updates and migrations for Duraxis. Node.js 24.15.0 or newer is required.

## Quick start

```bash
npx --package @duraxis/cli@latest duraxis init
# After local installation:
pnpm exec duraxis init
# Or with the executable on PATH:
duraxis init
```

For a reproducible non-interactive persistent ORM project:

```bash
duraxis init --framework standalone --driver disk --orm --migrations --package-manager pnpm --yes
pnpm exec duraxis migration:generate initial
pnpm exec duraxis migrate:up
pnpm exec duraxis doctor
```

Use `--no-install` for offline scaffolding, `--dry-run` to inspect a plan, and `--yes` for redirected input. Migrations are optional; Memory defaults to no migrations. NestJS requires ORM. One source-root configuration serves runtime and administration without importing the CLI. Existing NestJS AppModules receive direct registration; unrelated application code and persistence integrations are preserved.

The [setup and administration guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/cli/setup-reference.md) documents all options, package managers, storage configurations, named connections, environment provisioning, generated code, production deployment, safeguards and limitations.

`duraxis help` lists every command; `duraxis help init` lists every initialization option. New administration commands include `doctor`, `config:show`, `config:validate`, `config:set`, `connection:add`, `connection:list`, `storage:list`, `storage:check`, `generate:entity`, `generate:module`, `upgrade --check/--apply`. An unscoped `npx duraxis` does not identify this package.

## Configuration and loading

The preferred configuration uses `defineDuraxisConfig` from `@duraxis/core`, a driver factory, `location: import.meta.url` (or `__filename`), optional `autoLoadEntities` and `migrations: true`. See the [shared configuration API](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/cli/setup-reference.md) for complete examples, exact discovery boundaries and source/compiled behavior.

The CLI searches conventional root config names and actual source roots detected from Nest/TypeScript project configuration. `--config <path>` resolves ambiguity. Runtime and CLI use the same normalized package-relative storage/migration paths and validated entity schema. Standalone `createDatabase(config)` and `createORM(config)` own factory-created resources without depending on CLI or NestJS.

Duraxis registers synchronous Node.js `registerHooks()` before loading a config,
entity, or migration, including programmatic `loadConfig()` calls. No manual
loader registration, experimental Node flags, or extra runtime transpiler is
required. Native type stripping alone cannot implement TypeScript decorators.

Supported configuration formats are `.ts`, `.mts`, `.js`, `.mjs`, `.cts`, and
`.cjs`. Discovery checks those extensions in that order. `.ts` follows package.json module semantics; `.mts` executes as ESM and `.cts` as CommonJS. JavaScript keeps Node's ordinary
package/module semantics. Executable migration artifacts support ESM `.ts`,
`.mts`, `.js`, and `.mjs`; CommonJS migration artifacts are unsupported because
their executable form does not share the ESM checksum identity contract.

Standard Node resolution runs first. Only missing local relative/file-URL imports
in module graphs loaded by Duraxis receive source-extension fallbacks:
`.js` → `.ts`, `.mjs` → `.mts`, `.cjs` → `.cts`. Existing JavaScript wins. Bare
packages, package exports, built-ins, and dependencies under `node_modules` are
left to Node. Missing dependencies and execution errors propagate without retrying
another source module. Direct TypeScript imports, nested and dynamic imports,
file URLs, spaces, and Unicode filesystem names work through the same path.

The production dependency TypeScript 5.9.3 transpiles source with ES2022 output,
`experimentalDecorators: true`, `emitDecoratorMetadata: true`, and
`useDefineForClassFields: false`. Reflective metadata consumers must load their
usual `reflect-metadata` dependency before decorated modules. Entity columns
should declare their Core `type` explicitly. `tsconfig.json` path aliases,
custom compiler plugins, `.tsx`/`.jsx`, and TypeScript package sources inside
`node_modules` are not supported. Use relative imports or published package exports.
New CommonJS configurations use ordinary `.ts`/`.js` with package module semantics, and the CLI selects the matching ORM decorator registry. New migration files use ESM `.mts`/`.mjs` without per-directory module manifests. Avoid mixing independent ESM/CommonJS decorator registries within one entity graph.
Config files and migrations are trusted executable code; keep module initialization
free of database writes and external side effects.

Programmatic use needs no executable bootstrap:

```ts
import { loadConfig, disposeTypeScriptLoader } from "@duraxis/cli";
const { config } = await loadConfig(process.cwd());
// Use config and its asynchronous entity/migration callbacks here.
disposeTypeScriptLoader();
```

A library instance registers one hook pair, reuses it for repeated calls, and
tracks only explicitly loaded local module graphs. Hooks stay active for later
dynamic imports from those graphs. Call `disposeTypeScriptLoader()` when callbacks
no longer need them; it deregisters the hooks. Later loads initialize a new pair.
Graph tracking and Node's module cache remain in effect so cached callbacks keep
working after reinitialization. This is not a watch-mode/hot-reload facility. The CommonJS entry uses Node 24 require(ESM),
so both programmatic exports share the same implementation and hook state.

Local generation, local diff, offline check, and dry-run never call the database
factory. Other commands open the configured database. Disk requires exclusive
directory ownership: stop the application or use deployment sequencing that
releases that directory before invoking the CLI.

## Commands

Every command supports `--config`, `--database`, and `--json`. Unknown options and
options inappropriate for a command are errors. Errors exit with code 1; success
exits 0. `--json` emits machine-readable success results for inspection commands
and JSON errors on stderr. Initialization prompts on a terminal unless `--yes` is provided; redirected input never waits for prompts.

| Command                              | Behavior and options                                                                                                                                                                                        |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init`                               | Creates the source-root configuration and integrates NestJS; installs compatible dependencies by default. Migrations and ORM are optional. Use --dry-run and --no-install as needed.                        |
| `migration:create <name>`            | Creates a throwing manual template. Complete it and provide an expected snapshot before use.                                                                                                                |
| `migration:snapshot --schema <file>` | Saves an intended snapshot for the latest manual migration from a JSON array of Core collection definitions. Never overwrites a snapshot. Application verifies the result atomically.                       |
| `migration:generate <name>`          | Compares the latest local snapshot with exported entities and generates a self-contained migration/snapshot pair. No file on no-change. `--allow-destructive` authorizes generating removals.               |
| `migration:remove --yes`             | Removes the latest unpublished local migration and its snapshot after proving it is unapplied to this configured database. Also accepts an unfinished latest template.                                      |
| `migration:baseline <name> --yes`    | Adopts an existing matching managed catalog without reapplying creation. Creates initial artifacts, or validates and registers a single unmodified generated initial artifact.                              |
| `migrate:up`                         | Applies pending versions in ascending order, one transaction each. `--steps N` or `--to ID` (inclusive); `--allow-destructive` for schema removal.                                                          |
| `migrate:up --dry-run`               | Static local artifact preview; does not open the target database or execute callbacks. Applied/pending status is explicitly unknown. Supports `--steps` or `--to`.                                          |
| `migrate:down --yes`                 | Reverts the latest version; `--steps N` or `--to ID`. `--to` **retains** the target and reverts later versions. Requires usable `down()` implementations.                                                   |
| `migrate:status`                     | Displays applied/pending versions and validates checksums, history, snapshots, and managed catalog drift. Integrity failures exit nonzero.                                                                  |
| `migrate:diff`                       | Compares the latest local snapshot with current entities. `--persisted` instead compares the applied expected snapshot with persisted managed catalog in one transaction, while checking history integrity. |
| `migrate:check`                      | Checks local artifacts, snapshots, chain, applied checksums, managed drift, and unrepresented entity changes. `--offline` excludes database/history checks.                                                 |

`steps` and `to` are mutually exclusive. Names are sanitized to lowercase
underscore-separated names; paths and traversal components are rejected. IDs use
UTC milliseconds and advance beyond the latest local timestamp on collisions.
Exclusive filesystem creation prevents overwrites. Concurrent development branches
can produce divergent parents: rebase and regenerate unpublished branches before
release. There is no automatic history merge.

## Automatic and manual migrations

Generation uses snapshots, not an arbitrary development database. Entity metadata
is desired schema; snapshots are versioned expected schema; migration files are
executable changes; the persisted catalog and internal history are actual state.
Generated files embed definitions and never import current entities. Plans stage
the final catalog graph atomically, supporting circular foreign keys.

Type changes and newly required fields on existing collections require explicit
manual transformations, so generation rejects them. It does not infer renames.
Use `migration:create` and write `context.schema.renameField`, backfills, or other
transformations. For example:

```ts
import { defineMigration } from "@duraxis/migrations";
export default defineMigration({
  id: "20261127110000000_add_status", // Use the generated filename's ID.
  async up(context) {
    context.schema.addField("users", "status", { type: "string", required: true });
    await context.transform("users", (document) => ({ ...document, status: "active" }));
  },
  // Omit down when values cannot be safely restored.
});
```

Prepare a complete JSON array of intended managed collection definitions, then run:

```bash
pnpm exec duraxis migration:snapshot --schema expected-schema.json
pnpm exec duraxis migrate:up
```

The supplied snapshot is an intention, not proof that a manual callback is correct.
The runner verifies the actual resulting catalog hash before publication; Core
then validates existing documents, constraints, and indexes. A throwing template
or mismatched schema cannot acquire an applied history entry.

Generated removal of a field rejects existing values, even with
`--allow-destructive`; write an explicit `removeField` with `delete-values` to
acknowledge data loss. Generated collection drops have no automatic rollback.
Generated inverses for field/collection creation reject populated data. Unique
index creation validates duplicates; constraint failures roll back the version.

## Snapshots and immutable identity

Commit all migration files and snapshots, including the empty baseline. Every
migration must have one snapshot with matching ID, parent, and hash. Duplicate
TS/JS copies, missing applied files, orphan snapshots, incompatible formats,
checksum mismatches, and divergent chains are rejected. Production should contain
one executable format per migration, not both `.ts` and `.js` copies.

Artifact checksums normalize executable code with pinned TypeScript 5.9.3 (two
passes, ES2022 ESM, comments removed, TypeScript decorators, metadata enabled,
`useDefineForClassFields: false`). Compiled migrations must preserve this target
and ESM module form. Comments/types/formatting do not change identity; executable
edits do. External helper content is not transitively hashed: keep historical
migrations self-contained and pin unavoidable dependencies. Do not bundle,
minify, or downlevel production migrations. Snapshots and IDs accompany compiled
files unchanged. The packed consumer test verifies this deployment path.

## Existing databases and recovery

Baseline compares only entity-owned collections, permits unrelated collections,
and registers the initial generated schema in the same transaction that verifies
its persisted definitions. The same initial migration creates the schema on a new
empty database. Baseline refuses incompatible catalogs or existing history. If
registration fails after files were written, retain those files; rerun the
baseline command to validate the single generated initial artifact and register
it, provided persisted history is still empty. If history is already recorded,
inspect `migrate:status` instead.

History lives in protected transactional Core metadata, never a local JSON history
file. CAS publication coordinates runners across processes. Conflicts reload
history; identical committed versions are accepted and arbitrary callbacks are
never automatically replayed. Unknown publication outcomes are reconciled against
persisted receipts and Core recovery; inconclusive outcomes stop safely. Do not
assume an unknown outcome rolled back. Restore storage availability and inspect
status before further action. Checkpoints do not invalidate persisted receipts.

Generation/removal uses an exclusive `.duraxis-artifacts.lock` guard. Ordinary
pair-write failures remove the newly created migration. Removal renames both files
before deleting either. A process crash may leave the guard, a partial pair, or
`.removing-*` tombstones. Stop other writers, inspect/recover the intended pair
from version control or tombstones, verify the snapshot chain, then remove the
stale guard and run `migrate:check`. Filesystem pair updates are not a power-loss
atomic database transaction. Never remove guards automatically based on age.

Checking one configured database cannot prove a migration was never applied in
another environment. Never remove shared or released migrations. Checksums have
no default bypass flag. Rollback runs explicit transactional code against current
data; it never restores an old manifest or discards unrelated later writes.

## Deployment and CI

```bash
pnpm exec duraxis migrate:check --offline
pnpm exec duraxis migrate:up
pnpm exec duraxis migrate:check
# Start the application only after successful validation.
```

Ship the CLI in the migration job's image even when application dev dependencies
are omitted. For disk, release exclusive storage ownership before the job. For
S3, use the existing driver's conditional publication and namespace configuration;
ordinary application writers are not locked out by migrations. Quiesce writers
for incompatible changes. Use one deployment job, backups, and representative
pre-production data. Do not depend on process-local locks across replicas.

For NestJS, run migrations before application initialization with
`schema: { mode: "validate" }`, or `validate-managed` to reject extra indexes in
managed collections. No mandatory CLI dependency or automatic startup migration
is added to NestJS. Existing named connections, `forRootAsync`, entity auto-loading,
and transaction ownership are unchanged. Stop incompatible older replicas before
schema changes; use staged compatible releases for rolling deployments.

All transformed writes and affected-schema validation writes are staged in memory
until one atomic commit. Streaming reads do not provide bounded transaction size.
There is no online DDL, resumable batching, distributed maintenance lock, or
implicit partial migration commit. See [`@duraxis/migrations`](https://github.com/Joaopdiasventura/Duraxis/blob/main/packages/migrations/README.md)
for the programmatic API, recovery guarantees, and Core compatibility details.

## Central documentation

[Application and operating guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/cli/introduction.md), [framework ecosystem](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/product/ecosystem.md) and [compatibility](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/compatibility.md) connect this package to Core, ORM, migrations and driver ownership. [Exact public API](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/cli-api.md).

## 1.0.0 supported scope

This package is part of Duraxis V1, the stable, generally available embedded database framework for TypeScript and Node.js. The [stability contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/stability.md) governs supported APIs and storage compatibility. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt termination without global ownership recovery. Concurrent shared writers remain experimental. Configure `ownership: "exclusive"` explicitly for one owning runtime per namespace; interrupted exclusive ownership requires verified offline recovery. Destructive S3 GC is unavailable. Coordinate CLI and migration access with application writes.

All 0.x releases were beta releases. Duraxis 1.0.0 establishes the first stable public APIs and persistence formats at V1. Beta storage is unsupported: use a fresh directory or S3 namespace. See the [stable format contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/architecture/physical-formats.md) for rejection, recovery and future versioning rules.
