<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Compatibility and release status

Current 1.0.0 scope: follow the [authoritative release contract](../contributing/release-scope-1.0.0.md). S3 defaults to one owning runtime per encoded namespace, with concurrent requests and transactions. Shared-engine topology is experimental (`experimentalMultiRuntime: true`) and uses the same stable V1 storage representation. Destructive S3 GC is unavailable regardless of configuration. A crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

The documentation baseline is commit `3d5f579df38c349682d99aff12e7e3a028be11bf`. This describes implementation on that branch; a package manifest version is not proof that the same commit has reached npm. Verify published release notes, registry metadata and dependency ranges before installation. The source and release artifacts are authoritative for their respective revisions.

All existing 0.x packages were beta releases. The coordinated 1.0.0 release establishes the first stable public APIs and persistence baseline at V1. Beta databases/configurations/APIs have no backward compatibility guarantee. Stable storage requires fresh directories or S3 namespaces; unsupported beta representations are rejected without conversion. Public APIs follow semantic versioning from 1.0.0. This is the central maturity record; application guides focus on using the implemented contracts. Node.js 24.15.0+ is required. NestJS supports aligned peer majors 10, 11 and 12; recorded aggregate consumer smoke tests cover 10.4.22, 11.2.9 and 12.6.3, with the full Nest regression suite recorded on 12.6.3.

The [content manifest](../../website-context/content-manifest.json) records each baseline package version, engine and peer constraints. No single framework version is inferred. The [stable persistence contract](../architecture/physical-formats.md) gives each format family its V1 identity. Future incompatible formats require explicit increments and deliberate documented migration procedures. Current manifest versions remain beta until the release Changeset is applied. Do not downgrade a database merely because an earlier package can be installed.
