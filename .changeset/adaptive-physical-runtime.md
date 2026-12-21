---
"@duraxis/core": minor
"@duraxis/cli": minor
---

Add the explicit experimental APSE physical storage runtime, transactional binary
layouts, root-bound page policies, bounded physical optimization and authorized
reorganization/migration APIs. CPSE remains the default with its existing persisted
formats and public contracts. Add CLI physical migration and index reorganization
commands. Migration requires isolated namespaces and verified exclusive ownership;
real S3 and production qualification remain pending.
Expose built-in and custom physical codec selection through `DuraxisDatabaseOptions` and the shared `@duraxis/core/codecs` contracts. CPSE and APSE retain their existing defaults, while persisted codec identities reject incompatible compositions.
