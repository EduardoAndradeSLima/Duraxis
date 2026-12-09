<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/cli API reference

Generated from public exports at the documentation baseline. Application entry points are marked separately from engine/extension types. Signatures retain options and return types; follow linked adoption and lifecycle guidance before using low-level exports. Receive Transaction from a database callback rather than constructing it manually; QueryContext, planners, mappers and ownership internals are extension surfaces. Native getters are shown as accessors and static factories remain static.

## CLIIO

Engine/extension or supporting type. [Declaration](../../packages/cli/src/cli.ts).

```ts
export interface CLIIO {
  readonly cwd?: string;
  readonly out?: (message: string) => void;
  readonly error?: (message: string) => void;
  readonly fetch?: typeof fetch;
  readonly runProcess?: ProcessRunner;
  readonly prompt?: Prompt;
  readonly interactive?: boolean;
  readonly signal?: AbortSignal;
}
```

## disposeTypeScriptLoader

Engine/extension or supporting type. [Declaration](../../packages/cli/src/typescript-loader.ts).

```ts
function disposeTypeScriptLoader(): void;
```

## DuraxisConfig

Engine/extension or supporting type. [Declaration](../../packages/cli/src/config.ts).

```ts
export type DuraxisConfig = DuraxisConfiguration;
```

## DuraxisConnectionConfig

Engine/extension or supporting type. [Declaration](../../packages/cli/src/config.ts).

```ts
export interface DuraxisConnectionConfig {
  readonly settings?: unknown;
  readonly databaseOptions?: Omit<DuraxisDatabaseOptions, "storage">;
  readonly createStorage?: () => Promise<DuraxisDatabaseOptions["storage"]>;
  readonly moduleFormat?: "esm" | "cjs";
  readonly entities?:
    readonly EntityClass[] | (() => readonly EntityClass[] | Promise<readonly EntityClass[]>);
  readonly migrations?: {
    readonly directory: string;
    readonly snapshots: string;
    readonly format?: "ts" | "js" | "mts" | "mjs";
  };
  readonly createDatabase: () => DuraxisDatabase | Promise<DuraxisDatabase>;
}
```

## loadConfig

Engine/extension or supporting type. [Declaration](../../packages/cli/src/config.ts).

```ts
function loadConfig(
  cwd: string,
  explicit?: string,
  database?: string,
): Promise<{ config: DuraxisConnectionConfig; root: string; path: string }>;
```

## runCLI

Ownership administration uses the same sanitized classification for human and JSON output:
cleanup failure, unknown mutation outcome, cancellation, recognized storage codes, then a generic
command failure. Critical outcomes remain visible during signal cancellation. A confirmed
successful ownership publication remains successful; admitted publication is awaited within its
request deadline. CLI signal handlers are removed when the command finishes.

Application API. [Declaration](../../packages/cli/src/cli.ts).

```ts
function runCLI(args: readonly string[], io?: CLIIO): Promise<number>;
```
