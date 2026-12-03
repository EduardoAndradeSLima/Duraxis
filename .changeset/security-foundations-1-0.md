---
"@duraxis/core": patch
"@duraxis/storage": patch
"@duraxis/storage-disk": patch
"@duraxis/storage-memory": patch
"@duraxis/storage-s3": patch
---

Harden storage input ownership, directory persistence ordering, bounded descriptor reads and S3 object integrity. Disk uses a shallow shard layout and S3 uses physical envelope format 2; export JSON with the matching old adapter before upgrading existing 0.x data.

Publish durable indexed transaction outcome evidence in the authoritative control-head CAS, retain terminal evidence across ownership cleanup and history checkpoints, and bound recovery, reachability, index validation and administrative I/O. Add incremental history verification and LIST-only physical S3 inventory for dry-run maintenance. Destructive shared-storage garbage collection remains unsupported and is a 1.0.0 release blocker; see docs/security-hardening-1.0.0.md before releasing.
