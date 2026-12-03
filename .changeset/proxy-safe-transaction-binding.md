---
"@duraxis/nestjs": patch
---

Bind transaction managers to provider instances with an immutable, non-enumerable symbol so transparent instrumentation proxies share transactional readiness. Reject conflicting or invalid bindings and prevent duplicate transaction boundaries in metadata-preserving external wrappers.
