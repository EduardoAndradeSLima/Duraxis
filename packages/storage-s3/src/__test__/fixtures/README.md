<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Stable 1.0.0 namespace fixture

`stable-1.0.0.json` contains the exact physical objects produced by the repository's tagged
`@duraxis/storage@1.0.0`, `@duraxis/core@1.0.0` and `@duraxis/storage-s3@1.0.0` implementations.
Their TypeScript sources were transpiled with TypeScript 5.9.3 into an isolated temporary ESM
package tree and run against the existing FakeS3Transport. No current Core or S3 implementation
created these bytes. The database defines an indexed collection with an incrementing primary key
and commits one document, then leaves the owner active. Physical bodies are base64; metadata,
ETags, transaction ID and timestamps are retained. The compatibility test releases only the owner,
reads the old row and committed outcome, verifies integrity, and advances the sequence to 2.
