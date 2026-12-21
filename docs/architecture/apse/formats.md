<p align="center">
  <img src="../../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# APSE binary codec formats, V1

All integer fields are unsigned and little endian unless stated otherwise. Sizes
are in bytes. Unknown identities, versions, flags, tags, noncanonical encodings,
invalid lengths, trailing bytes and authentication failures reject. No legacy
reader or conversion is implicit. Three independently versioned families use magic
`DBM1`, `DBF1`, `DBP1` with an additional explicit `u16` version of 1. Changing any
family requires explicit admission and migration qualification before release.

## Primitives

`varuint` is shortest-form unsigned LEB128, at most eight bytes and at most
2^53−1. Overlong zero groups, unsafe arithmetic and truncation reject. A binary
string starts with an encoding byte: 0 means varuint byte count followed by strict
UTF-8 (including an initial BOM as a literal character); 1 means varuint code-unit
count followed by UTF-16LE, permitted only when an unpaired surrogate is present.
This canonical choice preserves unpaired surrogates, embedded NUL and supplementary
Unicode exactly while storing ordinary ASCII compactly. A number is a finite
little endian IEEE-754 binary64. Nonfinite doubles reject.

Logical JSON binary tags are:

| Tag | Value and payload                                                    |
| --- | -------------------------------------------------------------------- |
| 0   | null, no payload                                                     |
| 1   | false, no payload                                                    |
| 2   | true, no payload                                                     |
| 3   | number, 8 bytes                                                      |
| 4   | string                                                               |
| 5   | array: varuint count, then count encoded values                      |
| 6   | object: varuint count, sorted string keys, then corresponding values |

Object keys are strictly increasing by JS UTF-16 lexicographic order. Duplicate
keys reject. Decoding defines own properties, including `__proto__`, without
changing prototypes. Arrays are dense, without additional properties. Accessors,
proxies, cycles, symbols, undefined, bigint and non-normalized object types reject.
An allocation is bounded by both remaining input and explicit item/byte/depth
limits. Values are measured before one final output allocation; no JSON text is
constructed. Logical JSON byte accounting separately measures escaping and UTF-8
sizes without constructing JSON text.

## DBM and DBP envelope

| Offset   | Type          | Meaning                              |
| -------- | ------------- | ------------------------------------ |
| 0        | 4 ASCII bytes | family magic                         |
| 4        | u16           | family version, 1                    |
| 6        | u16           | flags, zero                          |
| 8        | u32           | total frame length                   |
| 12       | u32           | payload length, total minus 48       |
| 16       | bytes         | payload                              |
| total−32 | 32 raw bytes  | SHA-256 of all preceding frame bytes |

The checksum detects corruption; immutable object references must independently
anchor the complete-object digest in an authenticated parent before trusted use.

## DBM payload

Entity string; `u32` nonzero layout revision; `u8` record policy (0=compact,
1=grouped, 2=selective); `u8` fields per authentication group (0, 4, 1 respectively);
`u8` additional-fields flag (0/1);
varuint historical identity count; for each identity, `u32` nonzero increasing ID
and unique nonempty field name string; varuint active field count; for each active
field, `u32` increasing historical ID, `u8` type and `u8` nullable flag (0/1).

Type IDs: string=0, number=1, boolean=2, date=3, json=4. IDs are monotonically
allocated and never reused for another name within an entity's layout lineage.
The historical table retains removed fields. The active table refers only to
historical IDs; physical order is increasing field ID. Fixed offsets are derived
deterministically by assigning 8 bytes to numbers and 1 byte to booleans. Other
fields receive consecutive variable slots. Nullability, encodings, offsets, slot
counts and total fixed size are exposed by the resolved immutable layout.

At most 4,096 identities are allowed. The next revision is derived from the prior
layout. This codec does not publish schemas or decide transaction visibility.

## DBF record

| Offset                  | Type          | Meaning                                                                  |
| ----------------------- | ------------- | ------------------------------------------------------------------------ |
| 0                       | 4 ASCII bytes | DBF1                                                                     |
| 4                       | u16           | version 1                                                                |
| 6                       | u16           | flags: bit 0 means an additional-field map is present; other bits reject |
| 8                       | u32           | complete record length                                                   |
| 12                      | u32           | authenticated metadata length                                            |
| 16                      | 32 bytes      | complete DBM SHA-256                                                     |
| 48                      | u32           | exact logical JSON document byte count                                   |
| 52                      | bytes         | packed two-bit states, least significant pair first                      |
| following               | varuints      | one nonzero length per present variable field, in DBM order              |
| following if flag 0 set | varuint       | nonzero additional-map length                                            |
| following               | raw digests   | one SHA-256 per derived authentication group                             |
| metadata length         | bytes         | fixed region, size and offsets derived from DBM                          |
| following               | bytes         | present variable fields in DBM order                                     |
| following if flag 0 set | bytes         | nonempty additional-field binary object                                  |

States are 0=missing, 1=null, 2=present, 3=invalid. Unused bitmap bits must be zero.
Null rejects for nonnullable fields. Missing/null fixed slots are zero-filled;
these fields have no length entries or digests. Fixed widths, field counts and
revision are not repeated in DBF. Strings/dates contain one encoding byte followed
by raw UTF-8 or UTF-16LE, with the same canonical encoding choice as primitive
strings; no value tag or inner string length is repeated. JSON fields retain the
binary logical-value encoding. Empty additional maps are omitted; a present map
must be nonempty and cannot redefine declared fields.

All variable offsets follow by accumulating lengths after the fixed region.
The additional map, when present, terminates the record exactly. Metadata is at
most 256 KiB; records at most 16 MiB. Coverage, overflow and truncation reject.

Present fields are sorted by physical offset for grouping (including the additional
map, if present). Compact has no groups. Selective assigns one group per present
field. Grouped assigns consecutive chunks of four present fields. A group starts
at its first field offset and ends after its last field, including any fixed-slot
padding between them. The metadata stores only the SHA-256 of each derived group,
not duplicate offsets, widths, IDs or names. Group digests follow physical order.

Trusted references contain layout digest, total bytes, metadata bytes, complete
record digest and, for grouped/selective, metadata digest. Compact references must
omit the metadata digest and can only support complete reads. Full decoding checks
the complete digest, metadata (when applicable), all group digests, fixed padding,
layout binding, field types and logical byte count. Selective decoding authenticates
metadata before interpreting states/lengths, then verifies selected groups without
fetching the remaining payload. Missing fields and inline nulls require no field
range. Range responses must match bounds, complete length and opaque driver version.
Additional-field layouts currently plan complete reads rather than rejecting queries.

## DBP payload

`u8` node type (0=leaf, 1=internal); varuint key count; for each key, varuint raw
length followed by raw ordered-key bytes; then either count values (varuint length
and raw bytes each) or an internal-reference encoding. Mode 0 stores count+1
reference strings. Mode 1 stores a common namespace/node prefix string followed by
count+1 raw 68-byte UUID/SHA-256/policy references. Mode 1 is mandatory when every child uses the
same APSE node prefix; mode 0 rejects that noncanonical representation. Unknown
modes, malformed prefixes or truncated references reject.

Key count ≤4,096; raw key length 1..1,024; raw value length 0..262,144; complete
page ≤1 MiB. Keys must strictly increase under the existing logical byte ordering.
Leaf value counts and internal child counts must match the node type. There is
no persisted hexadecimal or Base64 key/value representation; in-memory shared
node models remain unchanged. Pages are immutable and individually checksummed.
The shared algorithms receive this codec explicitly. Hard entry counts and actual
encoded byte capacity both bound page formation. There is no prefix compression.

DBM/DBF/DBP v1 is the current APSE Binary representation. The recorded codec
measurements show the current sparse APSE sample is 74 bytes versus 43 bytes for
CPSE JSON; the fixed header and absent fixed-width slots make v1 unsuitable for
some sparse workloads. Varint integers, omitted fixed slots and page-key prefix
compression would change persisted interpretation and require a new explicit
format identity plus migration/admission readers. They were not applied to v1.
The benchmark evidence and its limits are recorded in
[qualification](qualification.md#measured-trade-offs).

## Namespace-bound references

The shared authoritative control key is namespace/manifest. Other APSE objects
use namespace/adaptive/v1/. Commit tokens encode UUID (16 bytes) followed by SHA-256 (32 bytes). Node tokens
append the 20-byte immutable policy below, for 68 raw bytes total. Tokens use
canonical unpadded Base64url externally.
Layout tokens are 32-byte whole-DBM SHA-256 digests. Basic immutable object tokens
contain kind 0, UUID and SHA-256 (49 bytes). DBF tokens contain kind 1 (compact) or
2 (authenticated metadata), UUID, whole-record digest, layout digest, u32 total
bytes and u32 metadata bytes; kind 2 appends the 32-byte metadata digest. Sizes
are 89 and 121 bytes respectively. Foreign prefixes, noncanonical tokens, invalid
UUIDs, unknown kinds and invalid lengths reject. Raw tokens are used inside DBP
rather than their hexadecimal/Base64 spelling. Logical ordered keys are unchanged.

## Core binary metadata

All families use the 16-byte header and 32-byte SHA-256 trailer described above,
with independently checked magic and version 1. Their payload is a binary logical
array [namespace, value]. No JSON encode/decode round trip is involved.

| Family                                | Magic | Value                                                                     |
| ------------------------------------- | ----- | ------------------------------------------------------------------------- |
| Atomic control with embedded manifest | DBH1  | Exact control object, engine=adaptive, engineVersion=1                    |
| Commit                                | DBC1  | [transaction UUID, previous commit reference or null]                     |
| Statistics                            | DBS1  | {entries, physical}; bounded schema/lifecycle and physical workload state |
| Lock                                  | DBL1  | Owner UUID and fencing sequence                                           |
| Lease                                 | DBE1  | Owner, fencing/priority, expiry, state, count and terminal evidence       |
| Outcome                               | DBO1  | [bound transaction UUID, 0=not committed or 1=committed]                  |
| Idempotency                           | DBI1  | Request-key map to transaction UUID and expiry                            |
| Sequences                             | DBQ1  | Sequence-key map to nonnegative safe integers                             |
| Fixed index policy                    | DBT1  | [maximum entries, maximum page bytes]; standalone codec                   |
| Physical migration progress           | DBX1  | Namespace-bound progress/source generation and validation state           |

DBH1 requires engine identity/version, format, control revision, data generation,
embedded data manifest, lock/lease/outcome roots and fencing sequence, with no
unknown fields. The embedded manifest carries format, transaction ID, commit head,
primary root, index roots, normalized catalog, layouts, lineages and maintenance.
New manifests also carry the optional `codecIdentity` string used to reject an
incompatible codec before data mutation. Existing Binary V1 manifests without
that field remain readable by BinaryCodec; new layout-backed codec compositions
must not claim an unmarked legacy catalog. This additive metadata field does not
change the DBH1 envelope or DBM1/DBF1/DBP1 byte formats.
Layouts and lineages are exact maps keyed by current collection name; every schema
requires both bindings and undeclared bindings reject. Lineages are transaction
UUIDs independent of content-deduplicated DBM identities. Maintenance timestamps
are nonnegative safe integers, keyed by index name or record-layout:collection. Shared
validators enforce schemas, declared index roots, generation consistency, UUIDs,
ownership and fencing. Immutable DBM persistence precedes transactional publication.
History and record references retain historical DBM objects.

## Immutable per-root page policy

Node reference bytes after the UUID/digest contain this exact 20-byte structure:

| Offset | Type | Meaning                                     |
| ------ | ---- | ------------------------------------------- |
| 0      | u16  | Policy format revision, 1                   |
| 2      | u16  | Maximum entries, 3..4096                    |
| 4      | u32  | Hard complete page byte limit, 256..1048576 |
| 8      | u32  | Leaf target bytes, 256..hard limit          |
| 12     | u32  | Internal target bytes, 256..hard limit      |
| 16     | u16  | Target occupancy times 10000, 5000..9500    |
| 18     | u16  | Flags, zero                                 |

SHA-256 of these canonical bytes is the stable policy identity. Root and child
references must carry identical policy bytes. A page must fit its authenticated
hard byte/entry limits. A single large entry can exceed a soft target while still
fitting the hard limit. Target occupancy guides candidate costing; it is not a
promise that every page maintains that exact occupancy after arbitrary writes.
Staging uses final-size references, avoiding capacity decisions based on shorter
placeholder strings. Policy changes build a separate CoW tree and atomically
publish a new root. Historical roots retain their original policy.

DBX1 progress includes source namespace/generation, schema fingerprint, target
engine, phase, position, primary cursor, copied count and destination generation.
Phases are copy, raw, administration, verify-source, verify-target, ready and cutover.
Progress is published with each bounded destination batch. Generations and source
schemas must still match on resumption. Locks, leases and outcome history are never
copied between namespaces.
