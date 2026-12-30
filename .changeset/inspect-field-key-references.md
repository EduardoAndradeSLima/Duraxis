---
"@duraxis/core": minor
---

Use the experimental `DuraxisDatabase.inspectEncryptionKeyReferences(keyId)` to count stored values and schema declarations that depend on a field encryption key. Set `maxRecords` to inspect the current snapshot in resumable batches.

The report covers the current snapshot and local default key. Retain keys required by other instances, older snapshots and backups. No migration or storage format change is required.
