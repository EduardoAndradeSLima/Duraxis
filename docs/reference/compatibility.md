<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Compatibility and release status

Duraxis 1.0.0 is the first stable, generally available release. The [stability contract](stability.md) is the canonical maturity policy. All nine public packages are stable; Memory, Disk and Amazon S3 are stable within their documented operating models. S3 defaults to shared ownership for hot reload and abrupt termination; concurrent shared writers remain experimental.

The published documentation baseline is commit `9b44e18bc54a190914ff7667cc400ca7a8ce3606`. The [content manifest](../../website-context/content-manifest.json) records the nine public 1.0.0 packages and actual private-package versions at that revision. Later package versions remain independent; consult package-specific changelogs and registry metadata when upgrading.

All existing 0.x packages were beta releases. The coordinated 1.0.0 release establishes the first stable public APIs and persistence baseline at V1. Beta databases/configurations/APIs have no backward compatibility guarantee. Stable storage requires fresh directories or S3 namespaces; unsupported beta representations are rejected without conversion. Public APIs follow semantic versioning from 1.0.0. The stability contract governs maturity; application guides focus on supported contracts. Node.js 24.15.0+ is required. NestJS supports aligned peer majors 10, 11 and 12; recorded aggregate consumer smoke tests cover 10.4.22, 11.2.9 and 12.6.3, with the full Nest regression suite recorded on 12.6.3.

The [content manifest](../../website-context/content-manifest.json) records each baseline package version, engine and peer constraints. No single framework version is inferred. The [stable persistence contract](../architecture/physical-formats.md) gives each format family its V1 identity. Future incompatible formats require explicit increments and deliberate documented migration procedures. The catalog retains versions at its documented baseline; it is not a live registry index. The baseline is a published stable release. Do not downgrade a database merely because an earlier package can be installed.

Segmented records are an optional document encoding within Duraxis V1. JSON remains the default;
JSON and segmented records can coexist, and each writer uses its configured encoding. Manifests
exclusively use format 1; this does not establish backward-readable compatibility. Older runtimes
cannot decode extended segmented references. They can open the namespace, read unaffected JSON
records and publish mutations before encountering an unsupported reference. There is no
namespace-wide rejection barrier or permanent encoding admission. Use compatible readers,
writers and administrative tools for namespaces containing segmented records. Returning to an
older runtime requires logical reconstruction into a fresh JSON namespace or a verified backup
without segmented records. See [conversion and operations](../queries/optimization.md#compatibility-and-operations).

The current source checkout also supports selecting a physical engine and codec independently through `physicalStorage` and `physicalCodec`; APSE remains experimental. New compositions bind engine and codec format identities before codec-specific decoding. Supported markerless CPSE data and historical APSE Binary V1 can reopen under their compatible composition. Other markerless experimental compositions are rejected. This is not a downgrade or implicit conversion mechanism. Package releases may expose a smaller surface than the current checkout; check the generated API reference and release notes for the exact installed version.
