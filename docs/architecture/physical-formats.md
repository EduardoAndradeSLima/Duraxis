<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Physical storage formats

Validate bytes and ownership rather than relying on object names alone.

## Decision and implementation

Core namespaces references, hashes immutable objects and decodes catalog/commit/control formats. Disk journals sharded immutable objects and validates declared lengths. S3 uses format-2 protected envelopes, nonces and tombstones; ETags are opaque condition tokens independent of SHA-256 integrity.

## Correctness, failure and cost

Preserve format-specific decoders and upgrade rules. Checksums detect corruption but do not authenticate writers. Old S3 format 1 and old Disk layouts need their documented export/upgrade procedure; there is no universal in-place conversion. Bounded decoding protects memory before allocation.

## Implementation evidence

- [Source](../../packages/core/src/commit/manifest.ts)
- [Tests](../../packages/core/src/__test__/manifest.spec.ts)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
