<p align="center">
  <img src="assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Contributing to Duraxis

Contributions include reproducible defects, documentation corrections, tests, storage conformance work and focused improvements. Read the [Code of Conduct](CODE_OF_CONDUCT.md) and [support guide](SUPPORT.md). Report sensitive security or data-integrity problems through [private disclosure](SECURITY.md).

## Start with a problem

Search [existing issues](https://github.com/Joaopdiasventura/Duraxis/issues) before opening a report. Use the [issue forms](https://github.com/Joaopdiasventura/Duraxis/issues/new/choose) for bugs, features, performance or documentation. Include a minimal reproduction and sanitized evidence. A feature proposal starts a discussion; it does not commit maintainers to implementation.

Look for verified `good first issue` and `help wanted` labels, or ask on an issue whether a bounded contribution would help. Discuss substantial API, persistence, transaction, storage or dependency-baseline changes before implementation. Follow [governance](GOVERNANCE.md) and consult the [architectural decisions](docs/decisions/README.md).

Fork the repository, create a focused branch from current `main` (for example `fix/transaction-regression`), and keep unrelated changes separate. Use clear, imperative commit subjects explaining the change; describe motivation and compatibility implications in the pull request. No special commit prefix is required by this guide.

## Signed commits and merging

Changes targeting `main` must satisfy the [live ruleset](https://github.com/Joaopdiasventura/Duraxis/rules/27120359): pull requests, verified signatures and linear history; `main` is protected against deletion and force pushes. See [CI operations](docs/contributing/ci-cd.md#repository-rules-and-administrator-review) for the dated settings review and the separate deployment-rule concern.

GitHub supports GPG, SSH and S/MIME signatures. Follow [signature setup](https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification) and [signing commits](https://docs.github.com/en/authentication/managing-commit-signature-verification/signing-commits); configure your key, then enable repository-local signing with `git config commit.gpgsign true` or sign explicitly with `git commit -S`. Check GitHub's verification status. A `Signed-off-by` trailer is not a cryptographic signature; this guide adds no DCO or CLA requirement.

Amending or rebasing creates new commits: sign the replacements (for example `git commit --amend -S` or `git rebase --gpg-sign`) and verify them again. Rewrite only your contribution branch, coordinating with collaborators and respecting its protections; never force-push `main`.

Squash and rebase merges produce linear history; merge commits do not. Signature checks also apply, and GitHub's rebase merge rewrites commits without preserving their original signatures. Do not assume that option is usable with required signing. Prefer an available compliant merge method. GitHub evaluates introduced commits and can reject unsigned head-branch commits even for squash; its signed final commit is not a blanket exemption. Sign development commits to avoid this, rather than assuming every historical commit must be re-signed. See [GitHub's ruleset behavior](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets).

Provide relevant local evidence and wait for PR validation, including **CI / ci-gate**, before maintainer review/merge. Administrators should require that aggregate check; the inspected ruleset does not itself declare a status-check requirement. Other branch protection settings could not be verified with the available integration.

## Development environment

Use the Node.js version in [.node-version](.node-version) and the pnpm version in [package.json](package.json)'s `packageManager`. These files, the engine constraints and [workspace configuration](pnpm-workspace.yaml) remain authoritative. Install the declared toolchain before running:

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck:only
pnpm test:run
```

Duraxis is a library workspace, not a database server with a root start command. Build the workspace, run its Vitest projects, and use the [executable application examples](docs/getting-started/README.md) to exercise application integration. `pnpm test:watch` builds and starts watch mode; rebuild changed dependencies when testing built artifacts.

Tests consume **built workspace artifacts**. Run `pnpm build` before `pnpm test:run`, focused Vitest runs, declaration checks or executable documentation checks; rebuild after runtime changes. Organize regression tests beside implementation under `src/__test__`. Use deterministic concurrency/fault cases and the private shared storage testkit for driver conformance. [Testing](docs/contributing/testing.md) documents project selectors, platform skips, packaging consumers and opt-in provider tests. Local simulators do not qualify real AWS behavior.

## Package boundaries

The nine public packages are `@duraxis/core`, `@duraxis/orm`, `@duraxis/nestjs`, `@duraxis/storage`, `@duraxis/storage-memory`, `@duraxis/storage-disk`, `@duraxis/storage-s3`, `@duraxis/migrations` and `@duraxis/cli`. Preserve the [package boundaries](docs/architecture/package-boundaries.md): storage contracts are separate from adapters, Core executes database operations, and ORM/NestJS build on public lower-layer contracts.

The workspace root and `@duraxis/storage-testkit` are private development packages. Do not expose testkit APIs as consumer APIs. Public packages version independently through Changesets; internal dependencies use `workspace:*` and resolve to publishable versions during packing. Do not replace workspace references with registry dependencies or assume a single framework version.

## Choose relevant checks

Run `pnpm format:check` for every change. The following checks supplement that baseline; explain omitted checks and relevant limitations in the pull request.

| Change                                           | Local validation                                                                                                                                                     |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prose, community policies or documentation links | `pnpm validate:docs`; also `pnpm validate:docs:examples` when executable examples or API usage change (build first)                                                  |
| Runtime, declarations or integration behavior    | `pnpm build`, `pnpm typecheck:only`, `pnpm test:run` (focused projects during iteration, relevant cross-package coverage before review)                              |
| Public exports or signatures                     | Runtime checks, regenerate API documentation as below, `pnpm validate:docs`, `pnpm validate:docs:examples`                                                           |
| Manifests, exports, dependencies or packaging    | `pnpm validate:manifests`; after build, `pnpm validate:artifacts` and `pnpm pack:check:built`                                                                        |
| CI, release or security tooling                  | `node --test scripts/ci/*.test.mjs`, `node scripts/check-release-security.mjs`, plus checks for affected tooling                                                     |
| Performance claims                               | Relevant correctness tests and reproducible [benchmark methodology](docs/performance/methodology.md), including baseline, repetitions and driver/environment details |

`pnpm pack:check:built` exercises packed packages in an external consumer and can need network/cache access. Ordinary documentation fixes do not need that packaging check. CI may conservatively run broader validation for executable configuration or unknown paths. Keep **CI / ci-gate** as the aggregate check; see [CI/CD](docs/contributing/ci-cd.md).

For public API changes, run `pnpm build` then `pnpm docs:api`. Review the generated `docs/reference/*-api.md` and `website-context/api-catalog.json`, run `pnpm docs:catalog` when catalog inputs change, and validate documentation and examples. Do not hand-edit generated signatures or baseline/evidence records to make validation pass. Follow the [canonical contribution workflow](docs/contributing/workflow.md).

## Documentation and releases

Update canonical documentation when public behavior changes, including operational restrictions and failure handling. Keep relative paths valid, use the existing logo/slogan on standalone documents, and preserve historical benchmark and release evidence. New documents under `docs/` or `website-context/` require explicit metadata classification; see the existing catalog and validators.

Consumer-visible public package behavior requires an appropriate Changeset:

```bash
pnpm changeset
```

Select affected public packages and explain the consumer impact: patch for compatible fixes, minor for compatible additions, major for breaking public contracts. Explicitly document persistence, migration, runtime and peer-requirement implications. Dependency updates require review for consumer impact too. Repository-only documentation, governance and tooling changes with no consumer-visible package effect do not require package releases or an empty Changeset. Follow [release policy](docs/contributing/releasing.md), [compatibility](docs/reference/compatibility.md) and the [stable release policy](docs/contributing/release-policy.md). Contributors should not manually bump versions or run publication commands.

## Dependency update review

Dependabot proposals follow the same validation, review and Changeset rules as other contributions. Weekly npm/pnpm workspace updates group ordinary minor/patch development and runtime dependencies separately; major and compatibility-sensitive updates remain individual proposals. Review Node.js and pnpm baselines, TypeScript (including the CLI's pinned runtime compiler), Changesets, aligned NestJS peers and storage SDK changes explicitly. Preserve `workspace:*`, the existing pnpm lockfile strategy and full SHA action pins. Inspect composite setup actions as well as workflows. Do not bypass audit, manifest, compatibility or publication gates, or automatically merge updates.

GitHub documents a [dependency-graph limitation for two-document pnpm lockfiles](https://docs.github.com/en/code-security/reference/supply-chain-security/dependency-graph-supported-package-ecosystems), which this repository currently uses. Administrators must verify actual dependency visibility and hosted update results; Dependabot alerts do not replace the existing pnpm audit and release checks.

## Review and merge

Use the pull request template, link related issues, describe trade-offs and provide commands actually executed. Small documentation fixes need only applicable evidence; engine changes need regression coverage for affected transaction, recovery and storage contracts. Keep test data synthetic and logs sanitized. Maintainers may request revisions, split a proposal or decline a change based on correctness, scope or maintenance cost. There is no guaranteed review timeline.

Maintainers decide acceptance and release scope after relevant checks and review. Address feedback in the pull request and keep the branch current when requested. Passing CI is necessary evidence, not a substitute for architectural or compatibility review. Do not weaken security checks, release eligibility or persistence safeguards to obtain a passing result.
