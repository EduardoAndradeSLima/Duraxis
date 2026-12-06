<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Stable release policy

Duraxis is a stable, generally available framework. The [stability contract](../reference/stability.md) defines public maturity, supported storage models and compatibility boundaries. This policy governs ongoing maintenance; the initial V1 assessment is historical and has no authority over future release eligibility.

## Versioning

Public packages version independently through Changesets. For each affected package:

| Release | Meaning                           |
| ------- | --------------------------------- |
| 1.0.x   | Backward-compatible fixes         |
| 1.x.0   | Backward-compatible functionality |
| 2.0.0   | Breaking public contract changes  |
| alpha   | Explicit experimental prerelease  |
| beta    | Explicit preview prerelease       |
| rc      | Explicit release candidate        |

Apply the same major/minor/patch rules to later stable lines. Explicitly summarize consumer impact. Review dependency and peer changes, runtime requirements, public exports, migration behavior and persistence compatibility. Format versions are independent of package versions; incompatible formats require explicit identities and supported migration guidance. Preserve `workspace:*` references and private-package boundaries. Repository-only documentation or governance changes do not require a package release.

## Required engineering validation

Use applicable regression tests, build and type checks, source manifest and built artifact validation, packed external-consumer checks, documentation/example consistency, Changesets and security checks. Assess public API, persistence format, migration and operational compatibility. Significant correctness, concurrency, recovery or security changes require focused evidence in addition to aggregate CI.

Preserve successful Linux/Windows and extended validation, exact-SHA trusted-main eligibility, audits, Gitleaks, full action SHA pins, protected publication environments, workflow permissions and npm Trusted Publishing. **CI / ci-gate** remains the aggregate validation check. The [release procedure](releasing.md) and [CI operations](ci-cd.md) describe the existing controls; a maintainer decision does not bypass them.

## Infrastructure-specific assurance

Real AWS execution is not a universal release requirement. The stable Amazon S3 backend is governed by its supported operating contract, not a requirement to certify every deployment. Run infrastructure-specific integration suites when relevant to a change or deployment, with explicit authorization, dedicated resources, least-privilege credentials and bounded cost. Record what actually ran and preserve skips and failures; never represent local simulations as real provider evidence.

Filesystem/device durability, IAM, encryption configuration, backup restoration and workload capacity remain deployment responsibilities. Unsupported distributed features and future engineering work are scope boundaries, not prerequisites for releasing fixes to stable functionality.

## Review and publication

Maintainers review scope, compatibility, test evidence, security and Changesets before approving versions and publication through the existing workflow. Document any change-specific unresolved defect or risk concretely. Historical initial-release recommendations do not classify current packages or replace this policy. Follow [governance](../../GOVERNANCE.md) and private [security disclosure](../../SECURITY.md).
