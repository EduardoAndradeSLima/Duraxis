---
"@duraxis/storage-s3": patch
"@duraxis/cli": patch
"@duraxis/nestjs": patch
"@duraxis/core": patch
---

Restore interrupted stable S3 namespaces in place through explicitly confirmed offline ownership recovery with read-only Core integrity and transaction-outcome validation and a conditional ownership release. Preserve data and the existing ownership format, retain ambiguous mutations, and release after definitive failures. Add CLI inspection/dry-run/recovery without a mandatory S3 dependency, SIGTERM migration cancellation, original-error preservation, and scoped Nest bootstrap cleanup for unrelated provider failures.

Handle rejected administrative operations without secondary unhandled rejections. Preserve cleanup failures and unknown mutation outcomes ahead of cancellation in both human and JSON diagnostics, retaining all original causes and awaiting admitted publications within their request deadlines.

Bound administrative verification with four physical read workers, the existing shared buffer budget, a verification deadline and complete inventory comparisons. Verify tombstones explicitly and reject missing or duplicated inventory objects. These internal safety limits add no public configuration or persistence format.

Drain concurrent Nest bootstrap initialization and close ready connections without waiting for slower providers, retaining original cleanup errors and releasing tracking references. Generate scoped Nest bootstrap entry points and qualify cooperative and forced restarts with the actual Nest CLI watch runner.
