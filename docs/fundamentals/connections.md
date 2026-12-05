<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Named connections

Use one shared configuration with `defaultConnection` and `connections`. `selectDuraxisConnection(config, name)` rejects unknown names. Each named connection needs isolated entity lists/discovery directories; Disk connections need distinct directories. Storage prefixes/namespaces separate logical data but are not authorization controls.

CLI commands select with `--database`. Nest `forFeature`, repository injection and `@Transactional({ connectionName })` must use the same name. A transaction-bound repository executes against that connection's physical transaction; there is no fallback to another connection.

Choose independent connections for genuinely independent commit domains. A transaction on one database does not atomically commit another. See [Nest connections](../integrations/nestjs/connections.md).
