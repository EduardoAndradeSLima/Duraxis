<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Shared configuration

`defineDuraxisConfig` from Core accepts a connection or a named `connections` map. A connection supplies `driver`, optional `location`/`baseDirectory`, `database` options, entities/discovery, schema mode and migrations. `createDatabase` initializes Core; `createORM` initializes mappings on the same model. Nest `forRoot` accepts the shared configuration.

## Optimizer profiles and effective choices

Profiles are opt-in presets on the existing `optimizer` option. Each selects the
cost-based strategy and an existing objective; explicit optimizer fields remain
valid overrides:

```ts
import { DuraxisDatabase } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const database = new DuraxisDatabase({
  storage: new MemoryStorageDriver(),
  optimizer: { profile: "latency" },
});

const effective = database.explainConfiguration();
console.log(effective.engine, effective.codec, effective.optimizer, effective.maturity);
```

The supported profiles are `balanced`, `latency`, `throughput`, `memory` and
`storage-cost`. `storage-cost` resolves to the existing `monetary-cost`
objective and requires an explicit price-bearing `optimizer.storageProfile`;
prices are workload estimates, not a provider quote. With no profile, the
existing rule-based strategy, balanced objective and driver-derived profile
remain unchanged. Profiles are objective presets, not claims that a physical
engine or codec wins for every workload.

`database.explainConfiguration()` reports the effective engine, codec format
identity, driver capability flags, physical policies, optimizer objective and
maturity without showing credentials or storage addresses. ORM forwards the
same report with `orm.explainConfiguration()`. Nest exposes it through the
connection's database (and `connection.explainConfiguration()`). CLI users can
run `duraxis config:explain --evaluate`; this explicitly evaluates the trusted
driver factory to report actual capabilities but does not open the database.
Static config inspection remains inert and will ask for `--evaluate` before
executing a factory.

The generated [physical composition matrix](../reference/compatibility.md#supported-physical-composition-maturity)
is sourced from Core's public composition catalog. CPSE JSON remains the stable
default. Supported APSE fixed/manual built-in codecs and policies are stable and
opt-in; automatic APSE maintenance and custom APSE codecs/drivers remain
experimental.

Prefer a driver factory: it receives a `DuraxisDriverContext` with root, directory, environment overrides and `resolvePath`. Factory-created drivers are owned by the resulting runtime by default. Supplied instances stay externally owned unless `closeStorage` is explicit. `.env` files are not implicitly loaded; provision environment variables or use Node's environment-file support. Full flags and environment naming remain in the [configuration specification](../cli/setup-reference.md).
