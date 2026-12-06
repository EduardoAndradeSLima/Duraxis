<p align="center">
  <img src="assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Governance

Duraxis is a maintainer-led open-source project. The current repository owner and maintainer is [@Joaopdiasventura](https://github.com/Joaopdiasventura). Contributors participate through issues, proposals, tests, documentation, implementation and review. Participation does not require appointment to a project role.

## Responsibilities and decisions

Maintainers steward correctness, package boundaries, public documentation, compatibility, dependency health, security reports and releases. They decide architectural direction, merge readiness, breaking changes and release scope. Review should explain concrete concerns, consider alternatives and treat contributors respectfully under the [Code of Conduct](CODE_OF_CONDUCT.md).

Routine changes can be proposed directly in focused pull requests. Discuss significant architectural changes in an issue before implementation and consult the [existing decisions](docs/decisions/README.md), [architecture](docs/architecture/README.md) and [contribution workflow](CONTRIBUTING.md). Maintainers may request an architectural decision record when it provides lasting rationale; every small change does not need an RFC.

A significant proposal should explain motivation, alternatives, public API implications, persistence compatibility, transaction correctness, storage implications, performance evidence, operational complexity, security implications, and migration/rollout strategy. State unknowns and unsupported cases explicitly. Passing tests alone does not establish safe transaction semantics, storage compatibility or deployment durability.

## Review and compatibility

Contributors supply applicable checks, regression evidence and documentation. Maintainers review scope, correctness, security and maintenance cost and decide whether to accept, revise, defer or decline. External PRs receive maintainer review and follow the [canonical repository controls](docs/contributing/ci-cd.md#repository-rules-and-administrator-review); green CI does not replace that review. Code ownership and the required review are enforced through the current rules, rather than inferred from CODEOWNERS alone.

The project remains operable by one maintainer. GitHub self-approval does not satisfy independent review; maintainer-authored PRs use the documented administrative path. The [recommended cumulative rulesets](docs/contributing/ci-cd.md#cumulative-main-rulesets) separate that review exception from integrity/CI enforcement. Current bypass access is broader, so its use must remain deliberate and must not waive integrity or validation. No second maintainer, committee or voting process is introduced.

Public packages version independently under [Changesets release policy](docs/contributing/releasing.md). Breaking API, persistence, migration, Node.js and peer changes require explicit maintainer consideration, consumer-facing documentation and appropriate versioning. The [compatibility record](docs/reference/compatibility.md), [format contract](docs/architecture/physical-formats.md) and [stability contract](docs/reference/stability.md) define commitments; this policy creates no additional LTS or backport promise.

## Release and security authority

Only authorized maintainers approve package releases and project security disclosures. Use the existing Changesets workflow, exact-commit CI eligibility, **CI / ci-gate**, protected `npm` environment and trusted publication controls. Review generated versions and changelogs. Release decisions preserve applicable engineering validation and documented public contracts. Follow the [stable release policy](docs/contributing/release-policy.md). The maintainer has established V1 General Availability, including stable Amazon S3 storage within its documented model; real AWS infrastructure qualification is not a universal release prerequisite. Preserve dated evidence separately from current maturity and record change-specific release decisions without bypassing automated controls.

Sensitive reports are handled privately under [SECURITY.md](SECURITY.md). Maintainers coordinate fixes, disclosure and advisories with reporters without exposing confidential details in issues or architectural proposals. The project does not have a separate security committee.

## Additional maintainers and disagreements

The current maintainer may invite additional maintainers based on sustained constructive contributions, sound technical judgment, review quality and care for database correctness and security. Agree on responsibilities and grant only necessary access; update ownership and public governance when appointments change. Access and responsibilities may be revised when participation or project needs change. There is no automatic appointment threshold.

Resolve technical disagreements by stating the problem, evidence, trade-offs and alternatives in the relevant issue or pull request. Maintainers make the final project decision and should record its rationale. Conduct concerns use the private reporting channel in the Code of Conduct. With a solo maintainer there is no independent internal appeal body; a reporter may request reconsideration or use GitHub's reporting mechanisms for platform-policy violations. Do not publish private incident details as part of a technical disagreement.
