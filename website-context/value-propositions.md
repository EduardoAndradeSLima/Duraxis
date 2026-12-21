<p align="center">
  <img src="../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Value propositions

| Outcome                        | Mechanism                                                  | Evidence                                             |
| ------------------------------ | ---------------------------------------------------------- | ---------------------------------------------------- |
| Control storage architecture   | StorageDriver boundary with official adapters              | [Storage](../docs/storage/introduction.md)           |
| Keep business changes coherent | Snapshot/dependency validation and conditional publication | [Transactions](../docs/transactions/introduction.md) |
| Write typed domain code        | Metadata, repositories and immutable aliases               | [ORM](../docs/orm/introduction.md)                   |
| Avoid eligible document reads  | Required-field/row coverage and encoded keys               | [Coverage](../docs/architecture/index-coverage.md)   |
| Evolve with reviewed history   | Transactional migration artifacts and snapshots            | [Migrations](../docs/migrations/workflow.md)         |
| See execution cost             | EXPLAIN, actual metrics and resource scopes                | [Observability](../docs/operations/observability.md) |

Benefits are conditional on documented API/driver requirements. Quantitative public copy must use benchmark-evidence.json rather than infer performance from architectural diagrams.
