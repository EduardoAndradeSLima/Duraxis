<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Security architecture

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Protect storage integrity and query boundaries without confusing them with authorization.

## Decision and implementation

Strict codecs, namespace-bound references, immutable hashes, JSON admission and bounded reads defend interpretation and resource usage. AES-GCM cursors bind continuation to query/generation/scope. Filesystem guards and conditional S3 envelopes protect their operational boundaries.

## Correctness, failure and cost

Checksums are not authentication; namespaces are not tenant authorization against direct storage writers. Restrict directory/bucket access and trust executable configuration/migrations. Redacted secret scans and controlled OIDC publication protect the development pipeline separately.

## Implementation evidence

- [Source](../../packages/core/src/security/storage-key-manager.ts)
- [Tests](../../packages/core/src/__test__/resources/security-hardening.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
