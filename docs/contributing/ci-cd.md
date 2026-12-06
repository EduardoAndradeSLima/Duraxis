<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# CI and release validation

Require **CI / ci-gate** in main branch protection. Keep the previous required checks until the new workflow has completed successfully on a pull request, then replace them with this stable gate. Enable Actions permission to create release pull requests and workflow dispatches. Retain the protected `npm` environment, its reviewer rules, and the existing npm Trusted Publisher bound to `publish.yml`; do not introduce npm tokens or a PAT.

CI always runs detection and quality/security validation. Only recognized Markdown documentation changes skip Linux functionality and Windows compatibility. Renames examine both old and new paths; missing bases, shallow history, executable, dependency, versioning and unknown changes select comprehensive validation. Documentation never authorizes a publication: release eligibility requires all functional jobs to succeed for an exact main push SHA.

Linux builds once, typechecks built declarations, runs all nine Vitest projects once, and checks manifests/artifacts. Windows builds once and runs all Core, CLI, migrations, disk and storage tests plus integration files importing platform-sensitive facilities. `node scripts/ci/windows-tests.mjs --list` prints that selection (57 files in the initial implementation). Full Windows tests and external package consumption remain mandatory before publication. Project isolation and disabled disk/S3 file parallelism remain configured in their original Vitest projects.

The composite setup reads Node from `.node-version` and pnpm from `package.json`. It caches the pnpm store, keyed by the setup action's OS/architecture and a hash of the lockfile, runtime file and manifest. Publication jobs disable that cache. No build artifacts or node_modules cross runners. Manual/package prepack builds remain intact. Only the publication action disables lifecycle scripts after building and validating its own tarballs; standalone development commands retain their existing builds.

Release runs after successful trusted push CI, or a manual dispatch with equivalent prior validation. The guard checks repository, event, branch, conclusion, exact SHA, successful required jobs and current main HEAD through GitHub's API. It checks again immediately before publication. Serialized execution and Changesets' registry checks prevent competing publication attempts; failed partial publications can retry unpublished packages. Main can advance during external npm operations, so repository governance should avoid changing release candidates during approved publication.

Version mode creates a Changesets PR without rebuilding the workspace. It explicitly dispatches CI on the generated branch because GITHUB_TOKEN suppresses ordinary PR events. Dispatch runs comprehensive CI and attaches checks to that branch's commit. A human-reviewed merge must subsequently receive successful main push CI before publication. Publish mode awaits the reusable extended Windows job, then independently builds/validates publication artifacts and runs full-history/current-file secret scans, audit and release policy checks. OIDC permission exists only in the npm environment publication job. No untrusted PR artifacts enter it.

Scheduled/manual extended validation runs complete Linux and Windows suites, Linux coverage and external consumption checks. External S3 is separately enabled by the extended manual `live-s3` input on main, with bucket/region variables and AWS credentials in the protected `s3-integration` environment; ordinary CI provides no AWS credentials. Vitest reports platform and infrastructure skips explicitly. Benchmarks remain a separate manual workflow.

Gitleaks 8.30.1 uses the official Linux x64 release archive, verified before extraction against pinned SHA-256 `551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb` (the official GitHub release asset digest). Updates require review of both version and checksum. PR scans use merge-base ranges; unavailable ranges fall back to full history. Full history is always checked before publication.

## Local evidence and remote activation

Local full-workspace measurements on the shared Linux host, Node 26.13.1 with 256 MiB old-space per process:

| Workers | Duration | Passed | Skipped |
| ------- | -------: | -----: | ------: |
| 2       |  69.69 s |    838 |      45 |
| 3       |  53.56 s |    838 |      45 |
| 4       |  53.35 s |    838 |      45 |

The verified Gitleaks binary installation took 1.97 s locally, versus the supplied approximately 38 s Go compilation baseline; this comparison is not a remote CI measurement.

Three workers are selected for primary Linux CI: 23.1% less local suite time than two, with nearly the same latency as four and less concurrency. Windows retains two. The unconstrained default was not run: this 12-CPU host had roughly 1 GiB available RAM and exhausted swap during validation. These measurements are not GitHub-hosted timings or evidence of a 40% remote improvement. Run representative PRs to measure total wall time and billable minutes before adjusting caps.

All locally requested build, typecheck, artifact and nine-tarball external-consumer checks passed; no publication was triggered. The 45 skips match the baseline: opt-in S3 integration and a Linux-inapplicable disk test. Five Node guard/regression tests cover conservative detection, release trust, job skips, unsafe workflow mutations and existing/consumed Changesets links. Actionlint validates workflow syntax. Security scans covered 128 Git commits and current repository files, with no leaks; dependency audit found no known vulnerabilities at validation time.

Activation: deploy the workflow changes through reviewed CI, verify the new gate and Windows selection remotely, configure branch protection, exercise a Changesets-generated PR dispatch, then approve the next eligible release through the existing npm environment. Test manual rejection of a stale/unvalidated SHA before enabling routine approvals. Remote Actions timing, Windows execution, OIDC claims, environment approvals and dispatch/check association require repository-side verification; local tests cannot certify them.

## Repository rules and administrator review

Checked on 2026-12-06 against the [active main ruleset](https://github.com/Joaopdiasventura/Duraxis/rules/27120359) and [effective branch rules](https://api.github.com/repos/Joaopdiasventura/Duraxis/rules/branches/main): `main` requires signatures, linear history, pull requests and a successful `npm` deployment, and blocks deletion and non-fast-forward updates. The ruleset specifies zero required approving reviews, no required CODEOWNERS review, and an additional approval condition for unattributed changes. Repository administrators have configured bypass access; this is not a recommendation to use it. General merge-method settings do not override linear history or signature checks. Contributor instructions are in [CONTRIBUTING.md](../../CONTRIBUTING.md#signed-commits-and-merging).

**Administrator configuration concern:** requiring an `npm` deployment before merging appears circular with `publish.yml`, which publishes from an eligible `main` commit after successful push CI. Ordinary contributors should not deploy or publish packages to unblock a pull request. Administrators must review this rule against the existing post-merge release design without weakening publication safeguards. No remote setting or workflow was changed by this review.

The inspected ruleset contains no required-status-check rule. Requiring **CI / ci-gate** remains the administrator recommendation above, not a verified setting. The branch-protection endpoint returned 403 to the integration, so separate classic protection requirements remain unverified. Recheck live settings when administering merges.

## Dependency automation and local actions

[Dependabot options](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference) support multiple manifest directories. The root Actions directory scans workflows and root action manifests, not nested local actions. The [official fetcher implementation](https://github.com/dependabot/dependabot-core/blob/51cb2e31e2d8db53b4f8f1e2986f0c41ec3effd1/github_actions/lib/dependabot/github_actions/file_fetcher.rb) also reads manifests in an explicitly configured non-root directory. The single Actions entry therefore lists `/` and `/.github/actions/setup-workspace`; these select distinct manifests. Add an explicit location when adding another local action. Preserve SHA pins and existing version comments during updates.

Check hosted update logs for both locations after merge. Until discovery is confirmed, and whenever update jobs fail, review the two setup-action references during the weekly dependency review: compare official releases with their full commit SHAs, review compatibility, update pins through a pull request, then run CI guards and `node scripts/check-release-security.mjs`. No automatic merge or alternate update service is needed. pnpm workspace updates remain under the existing npm entry; [ecosystem support](https://docs.github.com/en/code-security/reference/supply-chain-security/supported-ecosystems-and-repositories) includes pnpm and SHA-pinned Actions. The two-document pnpm dependency-graph limitation noted in [CONTRIBUTING.md](../../CONTRIBUTING.md#dependency-update-review) still applies.
