<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# One persistence ecosystem

Core executes transactions, documents, indexes and native queries. ORM maps domain entities, relationships and typed builders onto Core. NestJS resolves named connections and transaction-bound repositories. Migrations evolves data, catalog and history atomically per version. CLI initializes projects, loads trusted configuration, generates artifacts and runs administration commands.

The storage contract supports Memory, Disk and S3 adapters. Driver conformance tests are shared internally through the private storage-testkit package; applications do not install that package.

Install only the layers your application uses. Core depends on the storage contract and does not import ORM, NestJS or CLI. Migrations depends on Core; the CLI owns filesystem loading and migration artifact identity. [Package boundaries](../architecture/package-boundaries.md) and [API references](../reference/README.md) describe the extension surface.
