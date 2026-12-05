<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Initialize an application

Use `duraxis init --framework standalone --driver memory --no-orm --no-migrations --no-install --dry-run --json` for an offline plan. For a persistent ORM service choose disk, orm and migrations; run migrations before startup. `--yes` accepts defaults but never authorizes unsafe overwrites. Names, source roots, driver flags and package-manager detection are validated. The CLI does not provision buckets or implement custom storage. Full options, environment names, filesystem guards and recovery from installer failure are preserved in [CLI setup](setup-reference.md).

## Initialize and evolve a persistent project

The repository's [CLI lifecycle fixture](../../scripts/fixtures/migration-smoke.mjs) runs the sequence below in an isolated temporary project using local workspace packages and Disk storage. It retains the CLI's migration validation and checksum rules.

```bash
npx --package @duraxis/cli@latest duraxis init --framework standalone --driver disk --orm --migrations --yes
```

Initialization writes the shared source-root `duraxis.config.ts` (typically under `src/`) and configures entity discovery and migration locations for the chosen project. Inspect its output and generated migration/snapshot before applying. Start the application with its shared configuration and ORM, insert a User, close it, then add an optional `status` column to the entity. The tested fixture adapts `loadConfig` into a `DuraxisORM` instance and starts that application in a fresh process; generated standalone code can use `createORM` with the original shared config. Run `migration:generate add-user-status`, inspect the artifact, `migrate:diff`, then `migrate:up` and `migrate:check`. The fixture asserts two applied versions and verifies the original record survives.

For example, define the initial entity in the location imported by your shared configuration:

```ts
import { Column, Entity, PrimaryColumn } from "@duraxis/orm";

@Entity("users")
export class User {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) name!: string;
}
```

Register `User` in `entities` in the generated configuration before generating `initial-schema`. Once that migration is applied, initialize the ORM from the same configuration with schema validation, insert a user, and close the ORM before changing the schema.

The isolated fixture uses the following shared `duraxis.config.ts` at the project root. The migration and application processes use the same Disk directory and entity definition:

```ts
import { defineDuraxisConfig } from "@duraxis/core";
import { AsyncDiskStorageDriver } from "@duraxis/storage-disk";
import { resolve } from "node:path";
import { User } from "./entities.js";

export default defineDuraxisConfig({
  entities: [User],
  migrations: {
    directory: "./duraxis/migrations",
    snapshots: "./duraxis/snapshots",
    format: "ts",
  },
  driver: () => AsyncDiskStorageDriver.open({ directory: resolve("migration-data") }),
});
```

Generate and inspect the initial artifact, then apply it:

```bash
pnpm exec duraxis migration:generate initial-schema
pnpm exec duraxis migrate:up --dry-run
pnpm exec duraxis migrate:up
pnpm exec duraxis migrate:status --json
pnpm exec duraxis migrate:check
```

After applying the first migration, `node application.mjs` starts the application, inserts Alice and closes the Disk driver. This version resolves the entity from the loaded configuration, so CLI migration generation and application startup share the same class definitions:

```js
import { loadConfig } from "@duraxis/cli";
import { DuraxisORM } from "@duraxis/orm";

const { config } = await loadConfig(process.cwd());
const orm = new DuraxisORM({
  database: await config.createDatabase(),
  entities: await config.entities(),
  schema: { mode: "validate" },
  closeDatabase: true,
  closeStorage: true,
});
await orm.initialize();
try {
  const user = orm.metadata.all().find((item) => item.collection === "users");
  if (!user) throw new Error("Expected User entity");
  await orm.getRepository(user.entity).insert({ id: "one", name: "Alice" });
} finally {
  await orm.close();
}
```

Install the CLI, Core, ORM and Disk packages in the project, and enable TypeScript decorators as in the [installation guide](../getting-started/installation.md). Run the application only once for this fixture ID; a second insert with the same primary key fails. Now add the optional column and run:

```bash
pnpm exec duraxis migration:generate add-user-status
pnpm exec duraxis migrate:diff
pnpm exec duraxis migrate:up
pnpm exec duraxis migrate:status --json
pnpm exec duraxis migrate:check
```

Inspect the generated migration and snapshot before applying them. The fixture checks that both migrations are applied and that Alice is still present after rolling the second migration back. Reopen the application using the updated entity and read `one` to verify the same data in your project.

Rollback is a deliberate administrative operation: review the generated down migration and data effects, stop incompatible writers, back up, and run the documented `migrate:down` confirmation flow. The fixture verifies the earlier schema and original record after rollback. Existing migration files and checksums must remain immutable. Disk allows only one owner, so stop the running application before the separate CLI process opens the directory. Full options, destructive controls and named connections are in [the setup reference](setup-reference.md) and [migration workflow](../migrations/workflow.md).

After that review, `pnpm exec duraxis migrate:down --yes` applies the most recent down migration. The `--yes` flag confirms the operation; it does not override destructive migration safety checks.
