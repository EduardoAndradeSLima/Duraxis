---
"@duraxis/cli": minor
"@duraxis/core": minor
"@duraxis/migrations": minor
"@duraxis/nestjs": minor
"@duraxis/orm": minor
"@duraxis/storage-disk": minor
"@duraxis/storage-s3": minor
---

- Implemented PrimaryKeyCodec for encoding, decoding, and normalizing primary key values.
- Introduced generation rules for document values, including support for UUID v7 and incremental strategies.
- Added tests for generated values and schema evolution to ensure correctness of new features.
- Created decorators for primary and generated columns in ORM to streamline entity definitions.
- Enhanced validation for generation rules to prevent invalid configurations.
