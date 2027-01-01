---
"@duraxis/core": patch
---

Allow entity sorts that fit exactly within `maxSortRowsInMemory` to finish in memory without throwing or writing a temporary run. The working-memory budget still applies.

No persistence format, migration, runtime or peer dependency changes are required.
