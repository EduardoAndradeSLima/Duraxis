<p align="center">
  <img src="../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Application use cases

# Build around your application's data

**Document collaboration:** store project/document metadata, query relationships and aggregate comments per document node through a covering composite index. [Walkthrough](../docs/guides/document-platform.md).

**Reservations:** protect a known capacity identity, validate remaining units and publish reservation plus capacity changes together. [Walkthrough](../docs/guides/reservations.md).

**Inventory:** apply guarded stock changes, affected-row limits and explicit maintenance chunk boundaries. [Walkthrough](../docs/guides/inventory.md).

**Self-contained services:** persist on an exclusively owned Disk directory and verify close/reopen behavior. [Walkthrough](../docs/guides/disk-applications.md).

**Shared object persistence:** deploy cooperating instances against a conditional S3 prefix, with IAM, leases and outcome reconciliation. [Walkthrough](../docs/guides/s3-deployment.md).

These are implementation scenarios, not customer deployment claims. Choose storage and concurrency from requirements, then test failure and recovery behavior on the target stack. CTA: **Build your first application**.
