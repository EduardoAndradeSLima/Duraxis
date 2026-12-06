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

## Ongoing validation and security gates

Follow the [stable release policy](release-policy.md), which replaces initial V1 assessment criteria. Inspect successful Linux and Windows CI, extended validation, relevant regressions, documentation, build/type checks, manifests and packed consumer artifacts. Apply Changesets and assess API, dependency, migration and format compatibility before approving versions.

The security jobs retain dependency audits, pinned and checksum-verified Gitleaks scanning of history/current files and structural release-security checks. Exact-SHA eligibility, protected `npm` publication, existing permissions and Trusted Publishing remain mandatory automated controls. Administrators maintain required checks, environment protection, secret push protection and trusted-publisher bindings; static checks do not authenticate remote account settings. Verify provenance for released artifacts.

Real AWS suites are opt-in additional assurance for relevant changes or deployments, not a universal stability or ordinary publication prerequisite. Use dedicated authorized test resources, least-privilege credentials and request budgets. Test execution must remain accurately reported; process termination and local emulators do not certify every deployment's hardware or service behavior. See [testing](testing.md) and [production hardening](../operations/production-hardening.md).
