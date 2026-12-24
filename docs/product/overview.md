<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Duraxis: Embedded Database Framework

Duraxis runs its database engine inside a TypeScript/Node.js application. The process that uses the database also owns its runtime lifecycle: it opens a connection, performs database work, and closes resources according to the selected driver's contract. Duraxis does not require a separate database server process.

Applications can use Core directly, the standalone ORM, or NestJS integration. Each path uses the same transactional document and query model. The [product explanation](why-duraxis.md) describes what this embedded model means for application design and the choices it exposes.

Start with the [Core, ORM or NestJS selector](../getting-started/introduction.md). Then review [driver selection](../storage/choosing-a-driver.md), [physical composition](../architecture/apse/README.md), and the [compatibility contract](../reference/compatibility.md) before choosing persistent storage. Operational details and driver-specific recovery procedures are collected in [storage](../storage/README.md) and [operations](../operations/README.md).
