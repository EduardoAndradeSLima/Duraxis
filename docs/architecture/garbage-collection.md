<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Garbage collection

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Reclaim only objects proven outside required reachable state.

## Decision and implementation

ManifestReachabilityScanner follows catalog/index/document/history/control roots. Local exclusive maintenance uses the driver ownership model; cleanupOwnership removes safe terminal logical entries through CAS without deleting immutable S3 objects.

## Correctness, failure and cost

Destructive shared-storage GC is unsupported because remote snapshot/preparation protection is incomplete. S3 inventory is unverified physical information and dry-run-only. Checkpointing and GC preserve outcome/control roots, and uncertain reachability must not become deletion permission.

## Implementation evidence

- [Source](../../packages/core/src/gc/garbage-collector.ts)
- [Tests](../../packages/core/src/__test__/recovery/maintenance-production.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
