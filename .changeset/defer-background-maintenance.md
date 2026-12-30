---
"@duraxis/core": patch
---

Resume queued background work after exclusive maintenance on a shared driver.
Preserve paused tasks and prevent cancelled tasks from scheduling more work.
Keep statistics persistence independent of physical maintenance pauses and
respect the retry interval after write conflicts.

Preserve the original cancellation reason during transaction initialization.
No data migration or changes to persisted formats, runtime requirements, or peer dependencies are required.
