<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# CI and release validation

This is the canonical maintenance reference for repository rules, CI trust boundaries and administrative recommendations. Contributor instructions are in [CONTRIBUTING.md](../../CONTRIBUTING.md); stable maintenance follows the [release policy](release-policy.md).

## Contribution CI

Ordinary and fork contributions run through `pull_request`, with a read-only token, no AWS/npm secrets and no OIDC. Checkouts do not persist Git credentials. Change detection owns three routing decisions: the full functional suite, registered executable documentation examples, and physical/API compatibility. It uses both names from renames and deletions; an unknown path or missing Git history selects comprehensive validation. A docs-only PR with no executable example change skips functional and Windows suites. A docs-only PR that edits, removes or renames a registered example runs the examples once without the full Vitest suite.

Every `main` push and every `workflow_dispatch` runs comprehensive CI, including the physical/API compatibility job, even after a documentation-only change. This deliberately spends more validation on trusted branch updates so pending Changesets can be processed without weakening publication evidence. **CI / ci-gate** remains the aggregate check; its required context is `ci-gate`. All six dependency jobs must be present, and failures, cancellations, missing results or unexpected skips fail the gate.

For functional PRs, Linux builds once, typechecks declarations, runs the workspace Vitest suite, validates manifests/artifacts and runs executable examples once. The CI orchestration self-tests run once in `quality-security`. Windows runs the explicit 100-file inventory in `scripts/ci/windows-test-inventory.mjs`, retaining the previous selection and covering filesystem/path behavior, locking, CLI integration, process lifecycle/signals and the nested-document regression. Nest watch is checked on both Linux and Windows; platform-neutral artifact validation runs on Linux only. Extended validation retains full Windows tests and external packed-consumer checks before publication; scheduled/manual runs also cover Linux and coverage. Runtime versions come from `.node-version` and root `packageManager`; installation uses `pnpm install --frozen-lockfile`.

The `physical-compatibility` job runs the reviewed code against two independent historical runtimes. CPSE public API and persisted-data checks use Core built from `4f0e72b5f4c444f49ed4f89122e5a50cf7dc8195`, the main baseline recorded in [CPSE compatibility notes](../architecture/cpse-implementation.md). APSE historical admission uses the published `@duraxis/core@1.1.2` tarball, pinned to SHA-512 SRI `9iAJt1xbr2oecK2Xe1oYjQaBjpXNlOc1d/MTRq46ZmCE+a6SNOQAanq/hDUsyGOJQFV/LW6w4Lb0w5KgqjWM9A==`, plus its `@duraxis/storage@1.1.0` dependency pinned to `9A8vYEAj8mVQvBYzk5BfUZHQcCquBo2noNjcUb/h6P+SMpl9sOWpG3NoLWywdRSHHQiFfEM+JFoSbTGmlc+FfQ==`. The provisioning script verifies both archive hashes before extracting them. Qualification runs on Memory, Disk and the S3 SDK test transport; it has no AWS credentials or live S3 calls.

To provision the baselines locally, build the separate CPSE checkout and verify/extract the historical artifact:

```sh
git worktree add --detach .cache/cpse-baseline-src 4f0e72b5f4c444f49ed4f89122e5a50cf7dc8195
pnpm --dir .cache/cpse-baseline-src install --frozen-lockfile
pnpm --dir .cache/cpse-baseline-src build
node scripts/qualification/provision-apse-historical-core.mjs
```

Then set `CPSE_BASELINE_CORE_PATH=.cache/cpse-baseline-src/packages/core/dist/index.js` for `node scripts/qualification/check-cpse-public-api.mjs` and `node --experimental-strip-types scripts/qualification/qualify-cpse-compatibility.mjs`. Set `APSE_HISTORICAL_CORE_PATH=.cache/compatibility/core-1.1.2/package/dist/index.js` for `node scripts/qualification/qualify-apse-admission.mjs`. Rotate the CPSE SHA only after the new main baseline is independently built and both CPSE checks pass; rotate the APSE artifact version and SRI together only after qualifying the replacement historical artifact. The compatibility job disables dependency caching: its CPSE input is the pinned checkout and its lockfile, while the npm artifact is accepted only when its downloaded bytes match the pinned SRI. The regular workspace pnpm store cache remains keyed by the active lockfile, `.node-version` and `package.json` in the setup action.

## Release validation and Changesets

Manual release dispatch is limited to main. Release processing accepts only a successful completed push CI run from this repository's `main`, for its exact current HEAD SHA. The API guard requires one completed successful result for each expected job, including the aggregate gate; missing, duplicate, truncated, failed, cancelled or skipped evidence cannot authorize processing or publication. It rechecks main HEAD after retrieving evidence and is invoked again before versioning/publication. A documentation-only PR result or a fork/dispatch result cannot substitute for trusted main push CI. Release concurrency serializes release jobs, not updates to main: the branch can still advance during external npm operations after the last guard. Avoid advancing an approved publication candidate during that window; artifacts remain pinned to the checked SHA, and later guard invocations reject stale candidates.

Changesets mode selection follows successful eligibility. Version mode preserves authenticated Git and the existing Changesets Release PR. Because events created by `GITHUB_TOKEN` do not trigger normal PR CI, it explicitly dispatches `ci.yml` on `changeset-release/main`. That run performs comprehensive validation on the generated branch, produces the same check names and remains distinct from publication eligibility. Confirm the actual check association remotely after workflow changes. Merge the reviewed Release PR through the repository's current rules; the resulting main commit must pass its own push CI.

Publish mode waits for full Windows extended validation, rebuilds and checks packed consumers, runs full-history/current-file Gitleaks scans, dependency audit and structural release-policy checks, and rechecks exact-SHA eligibility before the publish action. OIDC remains confined to this job in the `npm` environment. npm Trusted Publishing, independent versions, GitHub Releases and automated tags remain unchanged. Contributors never publish packages or perform deployments to integrate a PR. No npm token or PAT is required by this architecture.

Mode, version and publish jobs disable the dependency cache. Reusable extended validation also disables it when supplied a release SHA. No PR artifacts, `node_modules` or built outputs are imported into privileged jobs. Ordinary read-only CI can use the pnpm store cache; GitHub scopes fork PR cache writes to the PR context. Cache scope is a platform control, not proof that arbitrary cached content is safe; privileged release validation uses fresh dependency installation and its own build.

## Trust boundaries and external contributions

Administrators should require workflow approval for external contributors and inspect the proposed diff before allowing execution. Approval permits a job to run; it does not certify its code. Fork tests can execute arbitrary JavaScript, lifecycle scripts and tools inside an ephemeral runner, so they receive no publication credentials and no write token. Do not run an unreviewed contribution locally with personal cloud credentials, publication access or sensitive environment variables.

A PR can modify its own workflows, classification scripts, tests and policy checks. A green `ci-gate` or a static test modified by that PR is **not an independent security boundary**. Maintainer review must inspect changes to `.github/`, `scripts/ci/`, security tooling, dependencies and CODEOWNERS, comparing them with the trusted base and preserving the intended checks. Repository review/approval settings and separation from privileged main-only publication provide the complementary controls. Never introduce `pull_request_target` to execute PR code, interpolate contributor-controlled values directly into shell commands, or consume fork artifacts in privileged workflows.

Real AWS tests remain an explicit main-only manual opt-in through the protected `s3-integration` environment. Common contributions need no AWS account or credentials. Infrastructure assurance is change/deployment-specific and does not alter Duraxis V1 GA classification.

## Repository rules and administrator review

Verified on 2026-12-06 (America/Sao_Paulo) against the [main ruleset](https://github.com/Joaopdiasventura/Duraxis/rules/27120359), [effective branch rules](https://api.github.com/repos/Joaopdiasventura/Duraxis/rules/branches/main) and repository metadata. Recheck live settings when administering merges; this section is the single settings inventory.

| Control                         | Verified configuration                                                                                                                                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ruleset                         | `27120359`, active, targeting `refs/heads/main`; only this ruleset was returned                                                                                                                                                              |
| Integrity                       | Deletion and force pushes blocked; linear history and verified commit signatures required                                                                                                                                                    |
| Pull requests                   | Required; Squash is the only allowed merge method for main                                                                                                                                                                                   |
| Review                          | One approving review, required Code Owner review, stale approvals dismissed, conversations resolved and extra approval for unattributed changes                                                                                              |
| Most recent push approval       | Not required                                                                                                                                                                                                                                 |
| Required CI                     | `ci-gate`, GitHub Actions integration `15368`; branch must be up to date                                                                                                                                                                     |
| Administrator bypass            | Pull requests only; this single ruleset's bypass can override more than review requirements                                                                                                                                                  |
| Pre-merge deployment            | None; the former `npm` deployment requirement is absent                                                                                                                                                                                      |
| General merge options           | Repository metadata still allows merge, squash and rebase globally; the ruleset restricts main to Squash                                                                                                                                     |
| Other General settings          | Auto-merge disabled; automatic head deletion and update-branch suggestion disabled; squash title `COMMIT_OR_PR_TITLE`, message `COMMIT_MESSAGES`                                                                                             |
| Private vulnerability reporting | Enabled, verified through the public API; [SECURITY.md](../../SECURITY.md) retains a maintainer fallback                                                                                                                                     |
| Publication environment         | `npm` exists with a custom branch policy allowing only `main`; returned protection rules contain no required-reviewer rule                                                                                                                   |
| Unverified administrative state | Actions default permissions/external-approval policy, Dependabot alerts/security updates and secret scanning/push protection could not be read with available access; npm Trusted Publisher bindings also require administrator confirmation |

The active Code Owner is `@Joaopdiasventura`. For external PRs the maintainer supplies the review. GitHub does not count self-approval for the maintainer's own PRs; any use of the current administrative PR bypass must remain deliberate and must not waive integrity or CI. The recommended split below provides stronger enforcement for that solo-maintainer case. The previous pre-merge deployment configuration no longer creates a merge/publication dependency.

## Recommended administrative configuration

These are recommendations, **not changes applied by this task**. Keep existing enforcement until replacements are verified; do not weaken checks to complete the transition.

### General

Disable merge commits, rebase merging and auto-merge; enable squash merging, automatic head-branch deletion and always suggesting branch updates. Set squash title to the PR title and squash message to the PR description. This preserves the contribution rationale and validation evidence in main history. Require useful PR titles/descriptions without imposing Conventional Commits, DCO or a CLA.

### Actions and protected resources

Use read-only default workflow permissions and approval for external-contributor workflows. Allow GitHub Actions to create/update PRs as required by Changesets; preserve its explicit branch CI dispatch. Restrict external Actions where operationally viable, allowing the existing SHA-pinned actions and required reusable workflows. Verify the protected `npm`/`s3-integration` environments, intended approval model, main-only publication branch and all nine npm Trusted Publisher bindings. Review native secret scanning, push protection, dependency visibility, Dependabot alerts and security updates separately; do not infer those settings from YAML.

### Cumulative main rulesets

Use two active rulesets targeting main:

| Ruleset          | Rules                                                                                                                                                                                 | Bypass                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `main-integrity` | Restrict deletions; block force pushes; linear history; signed commits; PR required with zero approvals in this layer; Squash only; `ci-gate` from Actions `15368`; up-to-date branch | No operational bypass                         |
| `main-review`    | PR required; one approving review; Code Owner review; dismiss stale approvals; resolve conversations; extra approval for unattributed changes; Squash only                            | Administrator bypass limited to pull requests |

Rulesets are cumulative: the maintainer can integrate their own reviewed PR by bypassing only the review layer, while signatures, PR use, linear history and CI remain enforced by `main-integrity`. External contributions still require maintainer approval. Confirm the generated Changesets PR can satisfy this combination before replacing the single current ruleset; do not grant automation a general integrity bypass to solve a review/signature problem.

For future release-tag protection, restrict updating and deleting published `@duraxis/*` release tags while permitting the existing publishing job to create new tags. Test matching and permissions against automated tag creation before enforcement; avoid a blanket creation restriction that breaks Changesets. No remote rulesets or tags were changed here.

## Dependency automation and manual updates

Version updates are managed manually. Both npm/pnpm and GitHub Actions entries in [dependabot.yml](../../.github/dependabot.yml) retain `open-pull-requests-limit: 0`; their required weekly schedule does not enable automatic version PRs. There are no automatic major/minor/patch groups or auto-merge rules.

Dependabot alerts identify known vulnerable dependencies. Dependabot security updates are a separate administrative feature that can propose remediation PRs even when version updates have limit zero. Neither feature's enabled state was verified in this audit. The existing `pnpm audit --audit-level high` CI/publication checks remain independent and mandatory. See [GitHub's security-update configuration](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/configure-security-updates).

Review package and Actions versions manually during maintenance, including the composite setup action. Check official releases, full commit SHAs and existing version comments; review Node/pnpm, CLI TypeScript identity, NestJS peers, Changesets and S3 SDK compatibility. Preserve workspace references/lockfile strategy, run relevant validation and include a Changeset for consumer-visible package changes. The Actions entry lists root workflows and `/.github/actions/setup-workspace` as distinct manifest locations; keep this coverage for security updates if enabled. The [two-document pnpm dependency-graph limitation](https://docs.github.com/en/code-security/reference/supply-chain-security/dependency-graph-supported-package-ecosystems) still requires administrator inspection of actual dependency visibility.

## Local evidence and remote activation

The following measurements and scan/test counts describe the earlier CI implementation, not current results or administrative settings. They are retained as dated engineering evidence; the policy and verified inventory above govern current maintenance.

Local full-workspace measurements on the shared Linux host, Node 26.13.1 with 256 MiB old-space per process:

| Workers | Duration | Passed | Skipped |
| ------- | -------: | -----: | ------: |
| 2       |  69.69 s |    838 |      45 |
| 3       |  53.56 s |    838 |      45 |
| 4       |  53.35 s |    838 |      45 |

The verified Gitleaks binary installation took 1.97 s locally, versus the supplied approximately 38 s Go compilation baseline; this comparison is not a remote CI measurement.

Three workers are selected for primary Linux CI: 23.1% less local suite time than two, with nearly the same latency as four and less concurrency. Windows retains two. The unconstrained default was not run: this 12-CPU host had roughly 1 GiB available RAM and exhausted swap during validation. These measurements are not GitHub-hosted timings or evidence of a 40% remote improvement. Run representative PRs to measure total wall time and billable minutes before adjusting caps.

All locally requested build, typecheck, artifact and nine-tarball external-consumer checks passed; no publication was triggered. The 45 skips match the baseline: opt-in S3 integration and a Linux-inapplicable disk test. Five Node guard/regression tests cover conservative detection, release trust, job skips, unsafe workflow mutations and existing/consumed Changesets links. Actionlint validates workflow syntax. Security scans covered 128 Git commits and current repository files, with no leaks; dependency audit found no known vulnerabilities at validation time.
