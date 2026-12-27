---
"@duraxis/core": minor
---

Set `encryption.activeKeyId` on `DuraxisDatabase` to select the default key for new or changed encrypted values. An explicit field `keyId` takes precedence. Omitting `activeKeyId` preserves the existing first-key default.

Changing the active key leaves existing ciphertext unchanged. Retain historical keys for records and backups that reference them. No migration or storage format change is required.
