<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Stable versioning and upgrades

All 0.x releases were beta releases. Duraxis 1.0.0 establishes the first stable API and persistence
baseline at V1. Backward compatibility with beta databases, metadata, layouts, cursors and APIs is
not provided. Use a fresh directory or S3 namespace for 1.0.0. Never open beta storage directly,
remove its guards, relabel its versions or copy its physical bytes into a stable deployment.
There is no beta compatibility or conversion acceptance criterion.

Public APIs follow semantic versioning from 1.0.0. Persistence families have independent version
counters: incompatible future format changes must increment the affected version and specify a
reviewed migration procedure. The [stable format contract](../architecture/physical-formats.md)
records the actual identities and rejection rules. No future migration framework is promised.

For updates within a compatible stable format, review package and peer ranges, pin a lockfile,
make and test a coherent stable V1 backup, rehearse on an isolated restored copy, and run schema,
migration-history, integrity, outcome and application checks. Stop the owning application before
a separate CLI or migration process accesses the namespace. CLI dependency upgrade changes
packages, not database format bytes or migration checksums. Application schema migrations remain
available; they are distinct from a persistence format conversion.

Rollback after new writes requires an independently reviewed restoration/reconciliation plan.
Do not assume an older package can decode a future persistence version simply because it installs.
