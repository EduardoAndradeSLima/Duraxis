---
"@duraxis/core": minor
---

Add experimental `DuraxisDatabase.rotateEncryptionKey()` to rewrite default-key fields in bounded, resumable batches and verify the remaining references in the current database. Stop writers throughout rotation and verification. Fields with an explicit `keyId` are preserved. Rotation requires a storage driver that verifies exclusive ownership.
