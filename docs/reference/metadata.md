<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Portable content metadata

The authoritative `website-context/document-metadata.json` catalog maps Markdown paths to metadata, using shared defaults and per-document overrides. Effective records contain id, title, description, category, audience, slug, order, packages, keywords, related, baseline, status, documentType, visibility, navigationGroup, prerequisites and nextSteps. IDs and public slugs are unique. order is stable within a category; related contains document IDs. Packages must match workspace names, including independently versioned metadata in the manifest. status is current for this baseline, not a claim of npm publication.

The [JSON schema](../../website-context/metadata.schema.json) defines the portable shape; the repository validator also checks cross-file references, source paths and evidence calculations. The content manifest is generated from these catalog records, while navigation and sitemap use IDs and version-independent slugs. Legacy detailed specifications and historical reports stay reachable by their existing file URLs; they are indexed as legacy/reference evidence rather than silently rewritten into current marketing.

The [integration contract](../../website-context/integration-contract.md) describes the consumer interface. Content-maintenance commands are in the [website handoff](../../website-context/README.md).
