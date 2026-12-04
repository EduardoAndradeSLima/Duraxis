# Storage authorization

Disk roots and ancestors must be trusted and inaccessible to concurrent external writers. S3 uses its default AWS credential chain; prefer short-lived IAM role credentials. Grant data access to the dedicated prefix and separate list/delete maintenance privileges. Conditional ETags, checksums and envelope key bindings do not authenticate a malicious authorized writer. An S3-compatible endpoint needs independent correctness verification. No built-in multi-tenant access-control service is implied by a namespace.
