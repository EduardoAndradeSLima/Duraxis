---
"@duraxis/storage-s3": minor
---

Improve S3 runtime lifecycle handling and eliminate process-level ownership conflicts during ordinary application restarts and hot reload.

Introduce explicit `ownership: "exclusive" | "shared"` configuration, making shared ownership the default and removing the previous experimental `experimentalMultiRuntime` option.

Reuse the existing persistent shared namespace marker to allow reopening after abrupt process termination without administrative ownership recovery or additional development commands.

Preserve explicit exclusive ownership, conditional transaction publication, transaction fencing, unknown-outcome reconciliation, administrative recovery, and stable V1 persistence formats.

Add regression coverage for repeated application restarts, forced process termination, transaction integrity, and standard NestJS watch-mode compatibility across supported platforms.

Applications requiring exclusive runtime ownership must explicitly configure `ownership: "exclusive"`. Existing active exclusive namespaces must be safely released before transitioning to shared ownership.

Concurrent shared writers remain experimental. Destructive S3 garbage collection remains unsupported.
