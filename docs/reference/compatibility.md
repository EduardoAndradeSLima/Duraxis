<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Compatibility and release status

Duraxis 1.0.0 is the first stable, generally available release. The [stability contract](stability.md) is the canonical maturity policy. All nine public packages are stable; Memory, Disk and Amazon S3 are stable within their documented operating models. Shared-engine S3 alone remains experimental and requires explicit opt-in.

The published documentation baseline is commit `9b44e18bc54a190914ff7667cc400ca7a8ce3606`. The [content manifest](../../website-context/content-manifest.json) records the nine public 1.0.0 packages and actual private-package versions at that revision. Later package versions remain independent; consult package-specific changelogs and registry metadata when upgrading.

All existing 0.x packages were beta releases. The coordinated 1.0.0 release establishes the first stable public APIs and persistence baseline at V1. Beta databases/configurations/APIs have no backward compatibility guarantee. Stable storage requires fresh directories or S3 namespaces; unsupported beta representations are rejected without conversion. Public APIs follow semantic versioning from 1.0.0. The stability contract governs maturity; application guides focus on supported contracts. Node.js 24.15.0+ is required. NestJS supports aligned peer majors 10, 11 and 12; recorded aggregate consumer smoke tests cover 10.4.22, 11.2.9 and 12.6.3, with the full Nest regression suite recorded on 12.6.3.

The [content manifest](../../website-context/content-manifest.json) records each baseline package version, engine and peer constraints. No single framework version is inferred. The [stable persistence contract](../architecture/physical-formats.md) gives each format family its V1 identity. Future incompatible formats require explicit increments and deliberate documented migration procedures. The catalog retains versions at its documented baseline; it is not a live registry index. The baseline is a published stable release. Do not downgrade a database merely because an earlier package can be installed.
