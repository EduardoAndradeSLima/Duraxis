# Shared configuration

`defineDuraxisConfig` from Core accepts a connection or a named `connections` map. A connection supplies `driver`, optional `location`/`baseDirectory`, `database` options, entities/discovery, schema mode and migrations. `createDatabase` initializes Core; `createORM` initializes mappings on the same model. Nest `forRoot` accepts the shared configuration.

Prefer a driver factory: it receives a `DuraxisDriverContext` with root, directory, environment overrides and `resolvePath`. Factory-created drivers are owned by the resulting runtime by default. Supplied instances stay externally owned unless `closeStorage` is explicit. `.env` files are not implicitly loaded; provision environment variables or use Node's environment-file support. Full flags and environment naming remain in the [configuration specification](../cli/setup-reference.md).
