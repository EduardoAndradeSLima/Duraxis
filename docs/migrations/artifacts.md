<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Artifacts and identity

CLI artifact identity uses its pinned TypeScript 5.9.3 normalizer, two ES2022 ESM transpile/print passes and removed comments. Formatting and type-only edits are excluded; executable changes alter the checksum. Imported helpers are not transitively hashed, so historical migrations must be self-contained with immutable dependencies. Ship supported ESM artifacts without bundling/minification or downlevel rewrites. Programmatic callers supply a checksum of the immutable executable artifact and an expected snapshot. See [the detailed identity contract](../reference/migrations-details.md).
