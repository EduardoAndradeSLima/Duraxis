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

V1 application documents remain standard JSON. Scalar/index encodings and embedded catalog/metadata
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
reconciliation remain supported. Stable V1 S3 read-only verification and explicitly confirmed offline
ownership release support recovery at the original prefix. Reconstruction into a fresh namespace
remains the fallback; see [offline recovery](../operations/s3-offline-recovery.md). Read-only access
never authorizes beta data, automatic takeover or mutation of the source claim.

Starting at 1.0.0, public APIs follow semantic versioning. A future incompatible format change
must increment the affected family's format version and have deliberate documented migration
rules before deployment. Package and format versions remain independent. Unsupported formats
must always reject safely. No speculative future migration framework is implemented.

## Segmented records

Core supports optional `recordFormat: "segmented"` within Duraxis V1. JSON remains the default.
All manifests use `format: 1`; immutable references identify document encoding independently.
Existing JSON references and segmented references coexist in snapshots. Each writer uses its
configured encoding. Disk/S3 envelopes, control heads, B+Tree pages and commit records retain
their existing format identities.

A segmented document is one immutable object. Its 16-byte header contains `DXREC002`, a big
endian directory length and total length. The bounded UTF-8 JSON directory declares format 2,
logical JSON bytes, payload bytes and sorted top-level fields. Each field has an offset, length
and SHA-256 digest. Payloads are independently encoded JSON values, preserving nested JSON,
null, missing fields, scalar encoding and date strings. Fields do not become separate objects.

The immutable reference retains its whole-object SHA-256 and adds directory byte count, total
record byte count and directory SHA-256. Protected primary-index pages bind that reference.
Selective reads authenticate the directory before trusting offsets, then verify selected field
digests and a consistent opaque storage version. Complete reads verify the original whole hash
and all segments. Bounds, overlap, field order, duplicate names, directory coverage and logical
document limits are checked. Coalesced gaps remain opaque; their bytes are never interpreted.

Directory metadata is limited to 256 KiB and 4096 fields. Normal document/storage/working-memory
limits continue to apply independently. Segment metadata increases stored bytes, most visibly for
small scalar documents; physical projection does not guarantee a net latency or request saving.

`convertRecords()` rewrites a bounded transactional batch while preserving values and generated
timestamps. Its continuation permits interruption between atomic batches. There is no automatic
destructive conversion or in-place downgrade. Use logical export into a fresh JSON namespace
or a verified backup without segmented records to return to older Core. Older runtimes may
open and mutate the namespace before encountering an unsupported reference; see
[compatibility](../reference/compatibility.md).

Statistics use a separate optional `namespace/statistics/catalog-v1` advisory cache, with
`duraxis.query-statistics`, format 1 and a SHA-256 checksum. It contains schema hashes and
distribution/size summaries without scalar frequency values. It is outside primary roots,
transaction history and the immutable-object GC sweep. Closed Disk backup includes it;
reconstruction may omit it safely. Invalid or missing summaries never prevent record access.
See [query optimization](../queries/optimization.md) for lifecycle and recovery behavior.
