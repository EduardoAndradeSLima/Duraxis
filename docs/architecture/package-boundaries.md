<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Package boundaries

Install the capabilities your application uses.

## Decision and implementation

Core imports only the storage contract at runtime. ORM depends on Core; Nest integrates ORM/Core with supported framework peers; migrations depends on Core. Drivers implement storage without importing ORM. CLI owns trusted file/config loading and commands.

## Correctness, failure and cost

Keep application imports on public package exports. Internal extension exports do not imply interchangeable physical formats. Package manifests and external consumption tests enforce ESM/CommonJS/declaration boundaries.

## Implementation evidence

- [Source](../../packages/core/package.json)
- [Tests](../../scripts/packaging/validate-packages.mjs)
- [Application model](../product/design-philosophy.md)
- [Operational controls](../operations/README.md)
