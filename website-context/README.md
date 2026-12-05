# Website content handoff

This directory is the informational contract for a separate website repository. It owns product copy, capability/evidence records and semantic organization, and identifies the official visual assets; it does not prescribe UI implementation or a technology stack.

Start with [product identity](product-identity.md), [homepage](homepage.md), [capabilities](capabilities.json), [benchmark evidence](benchmark-evidence.json) and the [integration contract](integration-contract.md). The [content manifest](content-manifest.json), [navigation](navigation.json) and [sitemap](sitemap.json) are generated from the authoritative [document metadata catalog](document-metadata.json) and the Markdown sources. Edit the catalog when adding or changing a document; explicitly classify historical evidence and technical specifications that do not have a catalog record. Run `pnpm docs:catalog` and `pnpm validate:docs` after changes. The website renders Markdown and these generated artifacts without parsing YAML headers. All content describes a pinned branch baseline; package publication must be verified separately.

## Maintenance commands

- Edit canonical Markdown, `document-metadata.json` or `capabilities.json`, then run `pnpm docs:catalog` and format the derived files.
- After application API changes, build once, run `pnpm docs:api`, then `pnpm docs:catalog`. API source fingerprints make unreviewed reference drift explicit.
- For complete example changes, run `pnpm validate:docs:examples --record` after formatting. The record hashes the exact TypeScript examples and complete README blocks that compiled and ran. Ordinary Markdown prose changes do not invalidate it.
- `pnpm validate:docs` verifies links, schemas, IDs/slugs, catalogs, source fingerprints, example records and benchmark calculations without building packages. Changed example/record files receive normal comprehensive CI; the existing Linux validation job executes the examples after its single build.

Baseline package records are read from the pinned documentation commit, so a Changesets version-only PR does not imply that all documentation examples or packages changed together. Update the baseline deliberately when refreshing branch capabilities. The producer validators use the repository and its locked TypeScript tools; a website consumer uses the portable data/schema from its pinned content set and does not need a running Duraxis engine or GitHub at runtime.
