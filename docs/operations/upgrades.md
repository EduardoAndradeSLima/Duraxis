<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Upgrade procedures

Use the CLI compatibility resolver or inspect package dependency/peer ranges, then pin a lockfile. Read each changed package changelog, compare persisted format requirements and back up before migration. Upgrade all cooperating writers before enabling a new control/metadata format. Existing migration metadata requires Core versions capable of reserved full-tree entries; downgrades are not assumed safe. CLI upgrade updates dependencies, not database bytes or migration checksum history. The [compatibility record](../reference/compatibility.md) centralizes maturity and baseline versions.

## Rehearse and roll out

1. Review changelogs, supported Node and peer versions, physical format compatibility and migration requirements for every affected package. Resolve a consistent version set and lock it.
2. Produce and test a coherent backup. In an isolated restored copy, install the candidate versions, validate migration history, apply reviewed migrations and run representative reads and writes.
3. Coordinate all writers before enabling changed control or metadata formats. Stop the Disk owner before running a separate migration process; shared-storage writers must follow a compatible rollout.
4. Verify application health, schema drift, integrity and transaction errors after deployment. Preserve logs and outcome identifiers if a publication result is uncertain.

Do not assume an older binary can open data written by a newer format or reverse a schema change. A rollback requires a reviewed down migration or tested restore plan appropriate to the actual data.
