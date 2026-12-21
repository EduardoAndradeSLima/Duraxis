<p align="center">
  <img src="../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Website content handoff

This directory is the informational contract for a separate website repository. It owns product copy, capability/evidence records and semantic organization, and identifies the official visual assets; it does not prescribe UI implementation or a technology stack.

Start with [product identity](product-identity.md), [homepage](homepage.md), [capabilities](capabilities.json), [benchmark evidence](benchmark-evidence.json) and the [integration contract](integration-contract.md). The [content manifest](content-manifest.json), [navigation](navigation.json) and [sitemap](sitemap.json) are generated from the authoritative [document metadata catalog](document-metadata.json) and the Markdown sources. Edit the catalog when adding or changing a document; explicitly classify historical evidence and technical specifications that do not have a catalog record. Run `pnpm docs:catalog` and `pnpm validate:docs` after changes. The website renders Markdown and these generated artifacts without parsing YAML headers. The published V1 baseline is `9b44e18bc54a190914ff7667cc400ca7a8ce3606`. The nine public package records identify stable 1.0.0 releases; private workspace versions remain independent. [Stability](../docs/reference/stability.md) is the maturity authority.

## Maintenance commands

- Edit canonical Markdown, `document-metadata.json` or `capabilities.json`, then run `pnpm docs:catalog` and format the derived files.
- After application API changes, build once, run `pnpm docs:api`, then `pnpm docs:catalog`. API source fingerprints make unreviewed reference drift explicit.
- Complete examples are canonical TypeScript files in `docs/examples/`. Rendered complete blocks carry a `docs-example` marker and are checked byte-for-byte against that source before compilation and execution. Other rendered code blocks are cataloged as excerpts; S3 configuration and the long-running Nest server are compile-only; the CLI init path is an offline smoke check. For intentional complete-example changes, run `pnpm validate:docs:examples --record` after formatting. The record hashes source files and marked rendered snippets. Ordinary prose changes do not require recording a new example result.
- `pnpm validate:docs` verifies links, schemas, IDs/slugs, catalogs, source fingerprints, example records and benchmark calculations without building packages. Changed example/record files receive normal comprehensive CI; the existing Linux validation job executes the examples after its single build.

Baseline package records are read from the pinned documentation commit, so a Changesets version-only PR does not imply that all documentation examples or packages changed together. Update the baseline deliberately when refreshing published capabilities. Preserve benchmark-specific source commits and measurements. The producer validators use the repository and its locked TypeScript tools; a website consumer uses the portable data/schema from its pinned content set and does not need a running Duraxis engine or GitHub at runtime.
