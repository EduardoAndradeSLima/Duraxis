<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/migrations API reference

Generated from public exports at the documentation baseline. Application entry points are marked separately from engine/extension types. Signatures retain options and return types; follow linked adoption and lifecycle guidance before using low-level exports. Receive Transaction from a database callback rather than constructing it manually; QueryContext, planners, mappers and ownership internals are extension surfaces. Native getters are shown as accessors and static factories remain static.

## applySchemaPlan

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/diff.ts).

```ts
function applySchemaPlan(context: MigrationContext, plan: SchemaPlan): Promise<void>;
```

## canonicalJSON

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/schema.ts).

```ts
function canonicalJSON(value: unknown): string;
```

## canonicalSchema

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/schema.ts).

```ts
function canonicalSchema(
  collections: readonly CollectionDefinition[],
): readonly CollectionDefinition[];
```

## checksum

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/schema.ts).

```ts
function checksum(value: string): string;
```

## createMigrationContext

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/context.ts).

```ts
function createMigrationContext(tx: Transaction): MigrationContext;
```

## createSnapshot

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/schema.ts).

```ts
function createSnapshot(
  migrationId: string | null,
  parentMigrationId: string | null,
  collections: readonly CollectionDefinition[],
): SchemaSnapshot;
```

## defineMigration

Application API. [Declaration](../../packages/migrations/src/runner.ts).

```ts
function defineMigration<const T extends DuraxisMigration>(migration: T): T;
```

## diffSchemas

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/diff.ts).

```ts
function diffSchemas(
  before: readonly CollectionDefinition[],
  after: readonly CollectionDefinition[],
): SchemaPlan;
```

## DuraxisMigration

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/runner.ts).

```ts
export interface DuraxisMigration {
  readonly id: string;
  up(context: MigrationContext): Promise<void> | void;
  down?(context: MigrationContext): Promise<void> | void;
}
```

## MigrationArtifact

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/runner.ts).

```ts
export interface MigrationArtifact {
  readonly migration: DuraxisMigration;
  readonly checksum: string;
  readonly snapshot: SchemaSnapshot;
}
```

## MigrationContext

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/context.ts).

```ts
export interface MigrationContext {
  readonly signal: AbortSignal;
  readonly schema: SchemaEditor;
  readonly get: Transaction["getDocument"];
  readonly scan: Transaction["scanCollection"];
  readonly insert: Transaction["insertDocument"];
  readonly update: Transaction["updateDocument"];
  readonly upsert: Transaction["upsertDocument"];
  readonly delete: Transaction["deleteDocument"];
  transform(
    collection: string,
    transform: (
      document: DocumentRecord,
      id: PrimaryKeyValue,
    ) => DocumentRecord | Promise<DocumentRecord>,
  ): Promise<void>;
}
```

## MigrationHistoryEntry

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/runner.ts).

```ts
export interface MigrationHistoryEntry {
  readonly id: string;
  readonly checksum: string;
  readonly appliedAt: string;
  readonly sequence: number;
  readonly schemaHash: string;
  readonly operationId: string;
}
```

## MigrationOperation

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/diff.ts).

```ts
export type MigrationOperation =
  | Change<"collection", CollectionDefinition>
  | Change<"field", FieldDefinition>
  | Change<"index", SecondaryIndexDefinition>
  | Change<"foreign-key", ForeignKeyDefinition>
  | Change<"additional-fields", boolean>;
```

## MigrationRisk

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/diff.ts).

```ts
export type MigrationRisk =
  "safe" | "requires-validation" | "requires-data-transformation" | "destructive";
```

## MigrationRunner

Application API. [Declaration](../../packages/migrations/src/runner.ts).

```ts
class MigrationRunner {
  constructor(database: DuraxisDatabase, artifacts: readonly MigrationArtifact[]);
  status(): Promise<{ applied: readonly MigrationHistoryEntry[]; pending: readonly string[] }>;
  drift(): Promise<SchemaPlan>;
  up(options?: RunOptions): Promise<readonly string[]>;
  down(options?: RunOptions): Promise<readonly string[]>;
  baseline(): Promise<void>;
}
```

## RunOptions

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/runner.ts).

```ts
export interface RunOptions {
  readonly steps?: number;
  readonly to?: string;
  readonly allowDestructive?: boolean;
}
```

## SchemaEditor

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/context.ts).

```ts
class SchemaEditor {
  #tx: Transaction;
  constructor(tx: Transaction);
  inspect(): readonly CollectionDefinition[];
  definition(name: string): CollectionDefinition;
  createCollection(definition: CollectionDefinition): void;
  createCollections(definitions: readonly CollectionDefinition[]): void;
  alterCollection(name: string, definition: CollectionDefinition): void;
  dropCollection(name: string): void;
  addField(collection: string, name: string, definition: FieldDefinition): void;
  alterField(collection: string, name: string, definition: FieldDefinition): void;
  removeField(
    collection: string,
    name: string,
    options: { strategy: "reject-if-populated" | "delete-values" },
  ): Promise<void>;
  renameField(collection: string, from: string, to: string): Promise<void>;
  addIndex(collection: string, index: SecondaryIndexDefinition): void;
  removeIndex(collection: string, name: string): void;
  addForeignKey(collection: string, definition: ForeignKeyDefinition): void;
  removeForeignKey(collection: string, name: string): void;
}
```

## schemaHash

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/schema.ts).

```ts
function schemaHash(collections: readonly CollectionDefinition[]): string;
```

## SchemaPlan

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/diff.ts).

```ts
export interface SchemaPlan {
  readonly before: readonly CollectionDefinition[];
  readonly after: readonly CollectionDefinition[];
  readonly operations: readonly MigrationOperation[];
}
```

## SchemaSnapshot

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/schema.ts).

```ts
export interface SchemaSnapshot {
  readonly identity: "duraxis.stable.schema";
  readonly formatVersion: 1;
  readonly migrationId: string | null;
  readonly parentMigrationId: string | null;
  readonly schemaHash: string;
  readonly collections: readonly CollectionDefinition[];
}
```

## validateArtifacts

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/runner.ts).

```ts
function validateArtifacts(artifacts: readonly MigrationArtifact[]): void;
```

## validateMigrationId

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/schema.ts).

```ts
function validateMigrationId(id: string): void;
```

## validateSnapshot

Engine/extension or supporting type. [Declaration](../../packages/migrations/src/schema.ts).

```ts
function validateSnapshot(snapshot: SchemaSnapshot): void;
```
