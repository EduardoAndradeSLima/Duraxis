<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Application scenarios

The following are implementation scenarios, not customer deployment claims.

| Scenario                  | Architecture                                            | Starting guide                                      |
| ------------------------- | ------------------------------------------------------- | --------------------------------------------------- |
| Document management       | ORM, comment aggregates, composite indexes              | [Document platform](../guides/document-platform.md) |
| Self-contained service    | Core or ORM with exclusively owned Disk                 | [Disk applications](../guides/disk-applications.md) |
| Reservation allocation    | Pessimistic record ownership and guarded updates        | [Reservations](../guides/reservations.md)           |
| Inventory workflows       | Transactions, indexed selectors and affected-row limits | [Inventory](../guides/inventory.md)                 |
| Shared object persistence | S3, conditional publication and bounded operations      | [S3 deployment](../guides/s3-deployment.md)         |
| Isolated tests            | Fresh Memory driver per fixture                         | [Testing](../guides/memory-testing.md)              |

Size resource budgets and test recovery against representative workloads before selecting a deployment. Use the [performance evidence](../performance/README.md) to understand measured mechanisms and their boundaries.
