---
"@duraxis/cli": patch
---

Add TypeScript version-aware Node.js type diagnostics to `duraxis doctor`, accounting for `@types/node` availability, `extends` inheritance, and `compilerOptions.types` discovery semantics across TypeScript 5.9, 6.0, and 7.
