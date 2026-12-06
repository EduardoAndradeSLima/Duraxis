<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Releasing

The nine public packages use independent Changesets versions. The workspace root and `@duraxis/storage-testkit` are private. Workspace dependencies use `workspace:*`; packing resolves them to publishable versions. Document breaking changes explicitly, including changes to persistent formats or the Node.js baseline.

## Release workflow

1. Run `pnpm changeset`, select affected public packages and record a consumer-facing summary with the appropriate version bump. Commit the changeset with the change.
2. Run `pnpm validate:release` and `pnpm changeset:status`. Validation builds, tests, inspects packages and exercises installed artifacts; it does not publish.
3. After changes reach `main`, the release workflow creates or updates a Release PR. Review its versions and changelogs before merging.
4. The publishing job uses the protected `npm` environment and Trusted Publishing to publish missing versions, tags and GitHub releases. `pnpm release` publishes packages and is reserved for an authorized maintainer or the publishing job.

## Prereleases

Start one Changesets prerelease channel with `pnpm changeset pre enter alpha`, `beta`, or `rc`; commit the resulting state and use the normal release workflow. To end the cycle, run `pnpm changeset pre exit`, version and validate the packages, then review the release PR. Avoid switching channels mid-cycle. Bootstrap previously unpublished packages with a stable release before starting prereleases.

## Publishing setup and bootstrap

Configure npm Trusted Publishing separately for each public package with owner `Joaopdiasventura`, repository `Duraxis`, workflow `publish.yml`, and environment `npm`. Protect the GitHub environment and allow Actions to create release PRs. External npm and GitHub configuration is required before OIDC publishing works.

A package that does not yet exist on npm must first be published by an authorized maintainer. Verify scope ownership, run `pnpm validate:release`, authenticate securely outside the repository, inspect packed tarballs and publish in dependency order: storage; drivers; core; orm and migrations; nestjs and cli. Never commit credentials. Configure Trusted Publishing after bootstrap.

## Compatibility checks

CI reads the pinned Node version from `.node-version`; all packages require Node.js 24.15.0 or newer. The CLI's pinned runtime TypeScript dependency is part of its decorator loader and migration artifact identity. Do not change it without checking compatibility. `pnpm pack:check:built` validates ESM, CommonJS, declarations, CLI and migration consumption in an external project. Migration metadata has downgrade restrictions described in the [Core package](../../packages/core/README.md).

## Security gates before 1.0.0

The CI matrix executes complete workspace validation on Linux and Windows, including
adapter conformance, deterministic Disk process termination, independent-process S3 HTTP
concurrency, and installed ESM/CommonJS consumption. POSIX signal cases and live AWS cases
retain their documented platform/explicit-opt-in constraints. A configured matrix is not proof
of a successful run on every OS; inspect all job results before release.

The security job runs the pinned package manager's vulnerability audit and a pinned, Go
checksum-verified Gitleaks CLI release against all Git history and repository files. No scanner
receives publication credentials or write permissions. `scripts/check-release-security.mjs`
checks pinned action references, frozen installation and the credential-free OIDC release
configuration. These static checks do not authenticate remote npm account settings.

Repository administrators must separately verify branch protection and required CI checks,
secret push protection, the protected `npm` environment's reviewers, and npm trusted-publisher
bindings for each package to this repository and `publish.yml`. Keep `contents: read` by default;
only the existing version/publish jobs receive their necessary elevated permissions. Verify
published provenance after an explicitly approved future release. Trusted publishing generates
provenance automatically, according to [npm's trusted publishing documentation](https://docs.npmjs.com/trusted-publishers/).
No npm tokens or alternate publication fallback are added here.

Live AWS tests remain opt-in and must use a dedicated test bucket/prefix, least-privilege
credentials, lifecycle/cleanup controls and a request budget. The local fake/HTTP suites do not
establish provider behavior or live cost. Power-loss durability needs deployment-specific
filesystem and hardware testing. Consult the [authoritative 1.0.0 release contract](release-scope-1.0.0.md) and its current NO-GO qualification gates before changing package versions or publishing. The historical hardening report remains an audit record, not the current scope definition.
