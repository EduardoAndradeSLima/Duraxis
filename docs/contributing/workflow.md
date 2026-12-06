<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Contribute to Duraxis

Use the runtime in .node-version and the declared pnpm version. Run frozen install, build once, typecheck:only, the relevant tests and package checks. CI uses the [canonical contribution and release controls](ci-cd.md): recognized documentation PRs use an optimized path, while main pushes and dispatches receive full functional validation. Extended/prepublication validation adds full Windows and external package consumption.

For documentation, verify APIs and examples against the intended baseline. Change canonical guidance rather than adding another independent technical explanation. Keep historical evidence immutable and qualify measurements. Run validate:docs, validate:docs:examples and format:check. Runtime changes that alter public exports or signatures also require regenerating the API reference after a build. Do not link permanent docs to consumable Changesets entries. [CI operations](ci-cd.md) and [releasing](releasing.md) contain maintainer procedures.

Follow the [contributor entry point](../../CONTRIBUTING.md), including [signed commits and merge requirements](../../CONTRIBUTING.md#signed-commits-and-merging), before preparing a pull request.
