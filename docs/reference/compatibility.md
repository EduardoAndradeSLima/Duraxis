<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Compatibility and release status

The documentation baseline is commit `3d5f579df38c349682d99aff12e7e3a028be11bf`. This describes implementation on that branch; a package manifest version is not proof that the same commit has reached npm. Verify published release notes, registry metadata and dependency ranges before installation. The source and release artifacts are authoritative for their respective revisions.

Duraxis packages are currently 0.x and version independently. Minor releases may change APIs or persisted formats. This is the central maturity record; application guides focus on using the implemented contracts. Node.js 24.15.0+ is required. NestJS supports aligned peer majors 10, 11 and 12; recorded aggregate consumer smoke tests cover 10.4.22, 11.2.9 and 12.6.3, with the full Nest regression suite recorded on 12.6.3.

The [content manifest](../../website-context/content-manifest.json) records each baseline package version, engine and peer constraints. No single framework version is inferred. Migration metadata, Disk layout, S3 envelope and Control Head upgrades have separate rules in the driver/engine references. Do not downgrade a database merely because an earlier package can be installed.
