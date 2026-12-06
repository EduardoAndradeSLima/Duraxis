<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Stable persistence format baseline

All Duraxis 0.x releases were beta releases. Duraxis 1.0.0 starts the stable product lifecycle,
public semantic versioning contract and official persistence format lifecycle. Every internal
versioned persistence family starts at **V1**, regardless of beta counters. Package versions,
transaction generations, fencing tokens, UUID versions, cryptographic identifiers, AWS SDK/HTTP
versions and migration sequence numbers are independent and are not reset.

## Stable V1 representations

| Family                          | V1 identity and version                                                                                                           |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Disk directory                  | Exact `.duraxis-format` identity `Duraxis stable disk storage V1` followed by a newline                                           |
| Disk object                     | `DXSOBJ01` magic; `duraxis.stable.disk-object` identity and `format: 1` in the protected header                                   |
| Disk journal frame              | `duraxis.stable.journal`, `format: 1`, sequence and checksum                                                                      |
| Disk owner / recovery guard     | `duraxis.stable.disk-owner` / `duraxis.stable.disk-recovery`, `format: 1`, identity and checksum checks                           |
| S3 physical envelope            | `DXS3S001` magic and `duraxis-format: 1`; protected state, physical namespace, nonce, lengths and digests                         |
| S3 namespace ownership          | `duraxis.stable.s3-owner`, `format: 1`, state and random nonce, inside the protected S3 envelope                                  |
| Atomic Control Head             | `duraxis.stable.control`, `format: 1`; required outcome, lock and lease root fields and checksum                                  |
| Data manifest and catalog       | `duraxis.stable.manifest`, `format: 1`; catalog/index roots and checksum                                                          |
| Commit record                   | `duraxis.stable.commit`, `format: 1`, transaction ID and previous record reference                                                |
| B+Tree page                     | `duraxis.stable.bptree`, `format: 1`, with existing byte and structural validation                                                |
| Record lock / transaction lease | `duraxis.stable.lock` / `duraxis.stable.lease`, `format: 1`; lease lock counts are required and terminal leases require evidence  |
| Outcome evidence value          | `duraxis.stable.outcome:1` prefix, terminal status and bound transaction ID, in a protected B+Tree page                           |
| Schema snapshot                 | `duraxis.stable.schema`, `formatVersion: 1`, schema hash and migration lineage                                                    |
| Migration history               | `duraxis.stable.migrations`, `formatVersion: 1`, revision and ordered receipts                                                    |
| Cursor                          | `duraxis.stable.cursor`, outer and encrypted payload `version: 1`; identity/version/key ID/namespace authenticated by AES-256-GCM |

Application documents remain standard JSON. Scalar/index encodings and embedded catalog/metadata
are governed by their enclosing stable V1 representations; JSON itself is not a Duraxis version.
Configuration is executable TypeScript/JavaScript, not a separately persisted versioned database
format. The beta raw-key cursor alias is removed; use `cursorEncryption` with a 32-byte keyring.
No compatibility adapter, data-only Control Head reader, missing-outcome-root variant, optional
legacy lease-count representation, beta cursor reader or automatic format conversion is retained.

## Fresh storage and explicit rejection

A stable deployment requires a fresh directory or configured S3 namespace. Existing beta data
must not be opened directly. Beta V1 values are not stable V1 merely because the counter matches:
new family identities/magic prevent collisions. There is no supported beta migration path.
Keep any beta installation isolated if its owners need to inspect it; do not feed its physical
files, envelopes, indexes, metadata or cursors to the stable runtime.

Disk admission rejects unmarked nonempty directories before acquiring ownership, repairing a
journal, creating object directories or cleaning files. A fresh directory receives a synchronized
stable marker before any database data. Reopen and administrative ownership recovery validate
that marker. Existing V1 journal rotation and recovery fallbacks are retained because they recover
interrupted **current-format** writes; they are not beta compatibility readers.

S3 uses `__duraxis_stable_v1/<base64url(normalized-prefix)>/` (`_` for empty), with `data/` objects
and a sibling `runtime` record. All topology modes use this one layout/format. A valid runtime
record establishes format identity. With no marker, bounded read-only admission inventories reject
old literal-prefix objects, previous beta ownership-layout objects and unmarked current-root data
before any PUT. Empty-prefix admission ignores other disjoint stable namespace roots; each is independently validated when opened.
Admission failure, invalid identities and unsupported versions fail closed without conversion.
Physical key limits apply after prefix encoding. IAM must cover the encoded root.

Experimental shared-engine mode requires `experimentalMultiRuntime: true`. It creates/joins a
persistent shared marker. It cannot join an active or interrupted exclusive owner; a stable default
runtime cannot steal a shared marker. A released exclusive marker can be conditionally transferred
according to the configured topology. Remote CAS and integrity protections remain mandatory;
S3 destructive GC remains unsupported in every mode.

## Stable recovery and future versioning

Stable V1 Disk reopen, journal recovery, closed-directory backup/restore and transaction outcome
reconciliation remain supported. Stable V1 S3 read-only recovery and offline reconstruction into
a fresh namespace remain supported; see [offline recovery](../operations/s3-offline-recovery.md).
Read-only recovery never authorizes beta data or in-place ownership takeover.

Starting at 1.0.0, public APIs follow semantic versioning. A future incompatible format change
must increment the affected family's format version and have deliberate documented migration
rules before deployment. Package and format versions remain independent. Unsupported formats
must always reject safely. No speculative future migration framework is implemented.
