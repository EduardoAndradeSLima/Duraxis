---
"@duraxis/storage": major
"@duraxis/storage-memory": major
"@duraxis/storage-disk": major
"@duraxis/storage-s3": major
"@duraxis/core": major
"@duraxis/orm": major
"@duraxis/nestjs": major
"@duraxis/migrations": major
"@duraxis/cli": major
---

Establish Duraxis 1.0.0 as the first stable API and persistence baseline. All 0.x releases were
beta releases; their databases, formats, metadata, configurations and deprecated APIs have no
compatibility guarantee. Every internal versioned persistence format starts at V1 with distinct
stable identities. Use fresh Disk directories or S3 namespaces. Incompatible or unmarked storage
is rejected before initialization, repair, reclamation or publication; no beta conversion is provided.

Remove data-only Control Head conversion, optional beta outcome-root/lease-count variants,
legacy history-based outcome lookup, raw-key cursor aliases and beta S3 layout reconstruction.
Preserve current-format journal crash recovery, fencing, checksums, resource bounds, encrypted
cursors, authoritative outcome evidence and stable V1 backup/restoration. S3 defaults to one
owning runtime; experimental shared operation uses the same stable V1 representation and requires
explicit opt-in. Destructive S3 GC remains disabled. No dependency or distributed coordination
infrastructure is introduced. See docs/contributing/release-scope-1.0.0.md for qualification gates.

All nine public packages are proposed together for 1.0.0. Private packages remain private.
Publication remains NO-GO pending external qualification; no package publication is authorized.
