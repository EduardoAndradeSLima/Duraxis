---
"@duraxis/core": minor
"@duraxis/orm": minor
---

Enable experimental randomized field encryption in Core and ORM. Configure named 32-byte keys on `DuraxisDatabase` and request plaintext explicitly with `decrypt`. Document queries omit encrypted fields by default. Partial updates preserve unchanged encrypted values.

Each encrypted value stores its format version and key identifier. Retain the corresponding keys when reopening or restoring a database. Existing collections require no migration unless you opt in. Enabling encryption on an existing plaintext field requires a separate migration and is currently rejected. Storage driver contracts, Node.js requirements and peer dependencies are unchanged.
