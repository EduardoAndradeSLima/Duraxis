<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Production hardening and operational limits

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Use these controls to qualify a deployment against its storage, workload and failure model. Verify backup/restore, authorization, capacity and recovery on the actual stack. [Compatibility and maturity](../reference/compatibility.md) are centralized separately; the [operations guides](README.md) turn these controls into application procedures.

## Storage and failure handling

Read [engine and storage architecture](../architecture/engine-specification.md) and the chosen driver README. Memory is volatile. Disk requires exclusive directory ownership; inspect the driver's reported durability and follow its documented recovery procedure after a crash. S3 requires conditional object semantics, correct bucket permissions and a stable prefix. S3-compatible services must be independently verified. Restrict access to the backing directory or bucket: checksums and namespaces are not authentication or tenant isolation against direct storage writers.

A failed conditional publish and a timed-out publish have different meanings. Handle `CommitOutcomeUnknownError` by retaining the transaction identity and using the documented outcome/status APIs; an unknown status is not proof of rollback. Do not blindly replay non-idempotent business actions. The distributed lease recovery option requires an explicit clock-skew assumption; review [distributed concurrency](../transactions/distributed-specification.md) before enabling it.

## Resource and lifecycle controls

Core requires bounded storage reads. `DuraxisDatabaseOptions.resources` overrides positive integer defaults defined in [resource-manager.ts](../../packages/core/src/resources/resource-manager.ts). Defaults include 64 concurrent transactions, 64 queries, 128 snapshots, 256 iterators, 1 MiB per document, 4 MiB per storage read, 128 MiB transaction working memory and 512 MiB database working memory. Limits also cover writes, query results, predicate complexity, locks, queueing, and deadlines. Accounted working memory is an engine budget, not a guarantee on total process RSS. Exhaustion and cancellation raise errors; applications should close iterators, transactions, databases, and owned drivers and handle failure during shutdown.

Cursors always use AES-256-GCM authenticated encryption. `cursorEncryption` supplies a rotating keyring. Beta raw-key aliases are removed; stable cursors use the V1 authenticated format. The default is random per database instance, so independent instances and restarts need shared persistent keys. See [cursor security](cursor-specification.md) for nonce, expiry, binding and rotation details. `accessScope` checks the supplied tenant context; it is not a substitute for storage authorization.

## Maintenance and upgrades

Verify integrity and history, maintain tested backups, and perform maintenance with the ownership guarantees required by the selected driver. Destructive shared-storage garbage collection is unsupported; logical ownership cleanup is distinct from deleting immutable objects. Long-lived or remote snapshots matter to reachability. Schema evolution and migration metadata have compatibility constraints documented in [Core](../../packages/core/README.md) and [migrations](../../packages/migrations/README.md). Upgrade all cooperating participants before using newer formats; do not assume downgrades are safe.

Current evidence includes simulated S3 and opt-in live checks, not a guarantee for every AWS region, endpoint, filesystem, power-loss scenario, or production workload. Monitor errors, conflicts, unknown outcomes, storage usage, resource limits, and application latency; rehearse failures under representative load.
