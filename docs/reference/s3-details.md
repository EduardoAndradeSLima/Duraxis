<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# storage-s3 detailed contracts

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Amazon S3 storage for Duraxis, with an internally managed AWS SDK v3 client. Applications only
import Duraxis APIs. Requires Node.js 24.15.0+ and a pre-existing general-purpose S3 bucket.
No network requests occur in the constructor.

## Installation and standalone usage

```bash
pnpm add @duraxis/core @duraxis/storage-s3
```

```ts
import { DuraxisDatabase } from "@duraxis/core";
import { S3StorageDriver } from "@duraxis/storage-s3";

const storage = new S3StorageDriver({
  bucket: "my-duraxis-bucket",
  prefix: "databases/orders",
  client: { region: "sa-east-1" },
});
const database = new DuraxisDatabase({ storage });
try {
  await database.transaction((tx) => {
    tx.put("greeting", new TextEncoder().encode("hello"));
  });
  await database.transaction(async (tx) => {
    console.log(new TextDecoder().decode((await tx.get("greeting"))!));
  });
} finally {
  await database.close({ closeStorage: true });
}
```

The AWS SDK is a regular runtime dependency of this package. Do not install or construct an AWS
SDK client separately. For ORM usage, also install `@duraxis/orm` and pass the same database to
`DuraxisORM` as with the other drivers.

## NestJS

Install `@duraxis/nestjs`, `@duraxis/orm`, `@duraxis/core` and `@duraxis/storage-s3` alongside the
normal NestJS dependencies:

```ts
import { Module } from "@nestjs/common";
import { DuraxisModule } from "@duraxis/nestjs";
import { S3StorageDriver } from "@duraxis/storage-s3";

@Module({
  imports: [
    DuraxisModule.forRootAsync({
      useFactory: async () => ({
        driver: new S3StorageDriver({
          client: { region: "sa-east-1" },
          bucket: "my-duraxis-bucket",
          prefix: "databases/orders",
        }),
        closeStorage: true,
        autoLoadEntities: true,
        schema: { mode: "validate" },
      }),
    }),
  ],
})
export class AppModule {}
```

Provision the schema before using `validate`; an explicitly chosen `create` mode can initialize
a new namespace. Feature modules continue using `DuraxisModule.forFeature([Entity])`, ordinary
`providers: [Service]` and `@Transactional()`.

Nest treats a supplied driver instance as externally owned. Set **`closeStorage: true`** to close
it on shutdown. Alternatively, return `driver: () => new S3StorageDriver(options)`; Nest owns
factory-created drivers by default. No Nest ownership or transaction lifecycle rules are changed.

## Configuration and credentials

```ts
import type { S3StorageDriverOptions } from "@duraxis/storage-s3";

const options: S3StorageDriverOptions = {
  bucket: "my-duraxis-bucket",
  prefix: "database-a", // normalized to "database-a/"
  client: {
    region: "sa-east-1",
    endpoint: "http://127.0.0.1:9000", // optional compatible endpoint
    forcePathStyle: true, // commonly required by local compatible services
    maxAttempts: 3, // read attempts only, from 1 to 10
    credentials: {
      // optional; normally omit this entire property
      accessKeyId: process.env.S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
      sessionToken: process.env.S3_SESSION_TOKEN,
    },
  },
};
```

Omitting credentials uses the internal SDK's default credential provider chain, including
environment credentials, shared configuration, workload identity, ECS and EC2 IAM roles.
Omitting `region` uses the SDK's region resolution. Prefer IAM roles with short-lived credentials
in production. Explicit credential objects are static snapshots; rotate them by replacing the
driver, or use the default role/provider chain for automatic refresh. Never hard-code secrets.

Endpoints must be HTTP(S) URLs without embedded credentials, query strings or fragments. Bucket
names must satisfy general-purpose bucket naming constraints. Directory buckets, access-point
ARNs and S3 on Outposts are outside this driver's supported configuration.

The configured prefix is a logical storage namespace, not a filesystem path. A trailing slash is
normalized and the complete UTF-8 prefix is encoded as one base64url path segment beneath
`__duraxis_stable_v1/` (`_` for empty). Data resides in `data/`, with a sibling `runtime` marker.
All modes use this single stable V1 layout. Nested configured prefixes map to disjoint roots.
Keys are case-sensitive and are not path-normalized. Physical keys remain bounded to 1,024 bytes.
IAM must authorize the actual encoded root, including runtime ownership. Fresh namespaces are
required; unmarked beta data is rejected before initialization. See the
[stable format baseline](../architecture/physical-formats.md).

## Storage format, versions and conditions

The local `StorageDriver` contract has conditional create, replacement and deletion, opaque
generation versions, isolated byte arrays, deterministic listing and shared `StorageError` codes.
The S3 implementation follows the same storage abstraction used by Core, ORM and NestJS.

Each physical object contains a versioned 152-byte envelope protecting the format, logical
state, payload length, random version identity, bucket/key binding and payload/header digests.
Metadata identifies stable format `1` (`DXS3S001` magic), repeats the protected header and records `live` or `deleted`
state. GET verifies exact header agreement and payload integrity before exposing the unchanged
logical bytes. Tombstones have empty payloads; empty live objects remain distinct and supported.
Beta envelopes, including beta V1, are rejected by distinct stable identity. There is no beta reader or conversion.

The **opaque quoted ETag** returned by S3 is the storage version. It is reused as an `If-Match`
value; it is not interpreted as a cryptographic checksum. S3 `VersionId` is never used as a
conditional token. GET, successful PUT and LIST agree on the current live object's ETag.
Versions must be reused exactly as issued; wildcard and multi-value conditional expressions
are not accepted. Missing or malformed service ETags fail explicitly.

The nonce changes the physical body for every write, including identical-value replacements,
deletions and recreations. This prevents ordinary same-content/ABA version reuse under S3's
ETag semantics, subject to the probabilistic uniqueness of random nonces and service tokens.
Payload integrity uses SHA-256 independently of ETag. This is not protection against an actor
authorized to rewrite both data and metadata. Copying/restoring old physical objects, external
unconditional writes or an endpoint that reuses ETags across distinct bodies invalidate the
concurrency assumptions. Bucket versioning is optional and does not replace these conditions.

| Operation           | Physical behavior                                                                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET                 | `GetObject`, consume/close body, decode envelope; `NoSuchKey` or a valid tombstone becomes `null`.                                                    |
| PUT `if-absent`     | `PutObject` with `If-None-Match: *`. An existing live object conflicts. A tombstone can be replaced using `If-Match` against its observed ETag.       |
| PUT `if-version`    | HEAD checks live state and version; `PutObject` still uses the caller's `If-Match` token atomically.                                                  |
| DELETE `if-version` | HEAD checks live state and version; a conditional `PutObject` replaces it with a new tombstone using `If-Match`.                                      |
| DELETE `if-absent`  | A read-only absence assertion using HEAD; success if logically absent, conflict if live. No object is removed.                                        |
| LIST                | `ListObjectsV2` pages plus HEAD per physical entry; filters tombstones and returns sorted logical keys, current ETags and last-modified milliseconds. |

All physical mutations are conditional writes. Metadata preflights never authorize an
unconditional overwrite: if another writer wins after HEAD, the final `If-Match` fails. Two
independent drivers racing against one version cannot both publish a replacement, deletion or
recreation. The implementation never uses a GET followed by an unconditional PUT/DELETE.

**Why tombstones?** An idempotent S3 deletion API is not the same contract as Duraxis's deletion
CAS, where a missing object conflicts and exactly one competing mutation may succeed. The
implementation uses conditional PUT's existence precondition to avoid depending on missing-key
DeleteObject behavior. `if-absent` deletion is simply an atomic read-only assertion: a later
concurrent create may succeed, which is consistent with the assertion's earlier observation.

Deleting replaces the body with a small persistent tombstone; it does not issue `DeleteObject`.
These objects intentionally remain to preserve logical state. Do not expire tombstones or restore
historical object generations while the database is active. In versioned buckets, old object
versions also retain previous payloads and incur storage costs. No supported maintenance operation selectively removes historical generations or tombstones.
Use the documented offline reconstruction procedure and a reviewed backup-retention policy;
no physical tombstone compactor is provided.

ListObjectsV2 includes ETag and LastModified, but no Duraxis state metadata or S3 VersionId.
HEAD is needed to exclude tombstones and read a coherent current ETag/state/timestamp tuple.
Up to 16 HEAD requests run concurrently per page, and all settle before shutdown or a listing
error is returned. No object bodies are downloaded during listing. LastModified is the current
generation's creation time, not the original logical key's first-ever creation time. Listing is
not a multi-object snapshot under concurrent writes; external exclusive maintenance remains
necessary for destructive GC. Generic HEAD 404s are confirmed with a narrow listing so missing
buckets and permission failures are not silently treated as missing objects.

## Transactions, uncertain outcomes and errors

The existing core writes immutable objects/index nodes and a commit-history record before
publishing the manifest with a conditional write. The manifest ETag is its optimistic publication
token. Losing that CAS raises the existing `TransactionConflictError`; the driver never retries
the transaction callback. These guarantees rely on a service that correctly implements strongly
consistent reads/listing and atomic `If-Match` / `If-None-Match` conditional writes.

The SDK has **one attempt for every request**. The driver explicitly retries safe reads only,
with bounded jitter, for selected transient failures (default three attempts). The public
`client.maxAttempts` controls these read attempts, never mutation retries. Access denial, invalid
requests and known unsupported operations are not automatically retried. Explicit 412 responses
and 409 `ConditionalRequestConflict` responses become conflicts; unrelated 409 errors remain errors.

A lost response, timeout, cancellation or server failure during a mutation may have happened
after S3 committed it. The driver throws `StorageError` with `OUTCOME_UNKNOWN` instead of claiming
failure or retrying into a false conflict. The core wraps manifest publication exceptions in
`CommitOutcomeUnknownError` and supplies the transaction ID for `database.getCommitStatus(id)`.
Commit history can establish `committed` even after later commits. An absent history entry means
`unknown`, not proof that an operation failed. Confirm status before deciding on an application retry.

Other failures map to `INVALID_KEY`, `ACCESS_DENIED`, `UNAVAILABLE`, `TIMEOUT`, `RESOURCE_LIMIT`,
`CORRUPTION`, `CLOSED` or `UNKNOWN` as appropriate. GET returns `null` only for confirmed key absence
or a valid tombstone. The driver does not log credentials or include configuration, object keys,
signed URLs or raw SDK messages in its public error messages. Original causes are retained for
diagnosis; apply your normal redaction policy before logging nested causes.

The implementation preserves the core's snapshot/optimistic transaction model. It does not add
distributed transactions, transparent conflict retries or a blanket full-ACID certification.

## Lifecycle, GC and metrics

One AWS client belongs to each driver. `close()` is idempotent, rejects new operations with
`CLOSED`, waits for active operations (including streams, pagination and retry waits), and then
destroys the client's resources. It does not force-cancel a hung request or impose a shutdown
deadline. Close after completing database/ORM work; close the database with `closeStorage: true`
or close the externally managed driver yourself.

GC uses listing timestamps and versions. A changed object's old ETag cannot authorize replacing
the newer generation with a tombstone. The existing core defaults GC to dry run; destructive GC
requires `exclusiveMaintenance: true` and an actual external guarantee that all application
instances, uploads and readers have stopped. The flag is an assertion, not an S3 distributed lock.
No destructive GC is enabled by this driver. S3 lifecycle policies must not expire live database
objects or commit-history records independently of Duraxis reachability.

`getMetrics()` returns a snapshot. `reads`, `writes`, `deletes` and `lists` count validated logical
driver calls, including conflicts. Bytes count successfully returned logical data and acknowledged
logical writes, excluding envelopes, tombstones and uncertain writes. `synchronizationWaitMs` is
zero because the driver has no local mutation lock. Counts are **not HTTP request counts**: HEAD
preflights, pagination, conflict checks and read retries add requests.

## Permissions and operational costs

Allow `s3:GetObject` and `s3:PutObject` for the dedicated object prefix, and `s3:ListBucket` on the
bucket with appropriate prefix restrictions. Initial admission requires LIST permission on the
normalized configured prefix, the previous beta ownership root (rejection detection only), and
the new stable encoded root. No beta bodies are read or converted. If these read-only inventories
cannot complete, creation fails closed. Empty configured prefixes require bucket-root listing;
prefer short dedicated namespace identifiers. HEAD uses GetObject permission. No bucket creation,
ACL, version-listing or DeleteObject permission is needed by the driver. Default bucket SSE-KMS
encryption also needs the appropriate KMS permissions (including decrypt and data-key generation).
The optional integration-test cleanup additionally needs `s3:DeleteObject` in its random test prefix.

Typical request costs are one PUT for a new key, one HEAD plus one PUT for a replacement/deletion,
and a failed PUT, HEAD and conditional PUT for recreation over a tombstone. Missing HEAD may add
a narrow LIST. Listing adds one HEAD per physical object, including retained tombstones. Duraxis
transactions can write many immutable/index objects; measure latency and request charges for your
workload. Full objects are buffered in memory, with 72 bytes of physical envelope overhead; this
driver uses single PUT, not multipart uploads (maximum physical object size 5 GiB). Versioning,
noncurrent generations, tombstones, KMS and data transfer can add costs.

MinIO and other compatible endpoints must be independently verified for all required conditions,
metadata, pagination and consistency. Passing a fake transport or MinIO test does not establish
Amazon S3 compatibility. Production bucket policies should prevent other writers from bypassing
the driver's conditional-write protocol. A correct configuration cannot compensate for a service
that ignores conditional headers.

## Tests

```bash
pnpm build
pnpm exec vitest run --project @duraxis/storage-s3
```

Default tests make no AWS requests and need no credentials. They reuse the storage conformance
suite, a fake SDK transport, the actual SDK against a loopback HTTP server, real core/ORM/Nest
modules, racing manifest publishers, unknown commit outcomes, retained recovery history and GC
version checks. Loopback tests verify serialized conditional headers and mutation retry behavior.

Live tests are disabled by default. To opt in for a dedicated test bucket:

```bash
DURAXIS_S3_INTEGRATION=1 \
DURAXIS_S3_TEST_BUCKET=my-dedicated-test-bucket \
DURAXIS_S3_TEST_REGION=sa-east-1 \
pnpm exec vitest run --project @duraxis/storage-s3 src/__test__/s3-integration.spec.ts
```

For a compatible endpoint, additionally set `DURAXIS_S3_TEST_ENDPOINT=http://127.0.0.1:9000` and
`DURAXIS_S3_TEST_PATH_STYLE=1`. Configure standard AWS credential environment variables or a role;
no SDK client code is needed. Live conformance tests include 100-way write/CAS races and incur
requests. Each run creates a random `duraxis-integration/<UUID>/` namespace. Cleanup conditionally
deletes only that run's current objects. Versioned buckets retain historical versions/delete markers;
use a dedicated bucket and arrange their cleanup separately. Interrupted tests can leave isolated
test objects. Never point live tests at an active application's namespace.

## Physical stable V1

Stable V1 uses a 152-byte envelope protecting the version marker, live/deleted state, payload
length, random 256-bit version identity, bucket/physical-key binding, payload SHA-256 and header
SHA-256. Metadata repeats the protected header so HEAD paths check state and namespace without
downloading the payload; full GET verifies exact header agreement and payload integrity. These
are corruption checks, not authentication against arbitrary bucket writers. Tombstones require
an empty payload. Every rewrite has fresh random bytes, including identical payloads and deletes,
so content-derived ETags do not repeat in an ABA sequence. ETags remain opaque conditional-write
tokens: Duraxis never assumes an MD5 algorithm or interprets encryption-specific ETags.

All 0.x releases were beta releases. Their physical formats are unsupported. Stable V1 requires a fresh namespace and distinct format identity; matching beta version counters never authorize access.

`iterateInventory()` provides a separate physical candidate inventory using ListObjectsV2
without per-key HEAD requests. Every entry is explicitly `logicalState: "unverified"`; it may
be a tombstone and does not establish liveness, payload integrity or reachability. Logical
`iterate()`/`list()` retain their protected metadata checks. Core uses the physical inventory
only for dry-run maintenance and sets `physicalInventory: true` in its report. Candidate counts
in that report can include existing tombstones. No new mutable maintenance index is introduced.
Destructive shared-storage GC remains disabled.

## Default ownership layout and recovery options

`ownership` is `"shared"` by default and enables persistent namespace admission without
exclusive process ownership. Configure `ownership: "exclusive"` explicitly for a single owning
runtime. `recoveryReadOnly` defaults to false and, when
explicitly true, rejects all mutations before remote I/O and never acquires/releases ownership.
The stable physical root encodes the normalized configured prefix as one base64url segment beneath
`__duraxis_stable_v1/`; `_` represents empty. Data resides in `data/`, with a sibling protected
`runtime` claim. Shared mode uses the same stable V1 layout and a persistent shared marker; it cannot join an active exclusive owner. IAM policy
must use the actual encoded root and cover the claim as well as data. A namespace is an isolation
boundary for cooperating drivers, not authorization against privileged bucket writers.

Exclusive ownership adds conditional requests at first use and graceful close; it adds no per-transaction
renewals. Claim mutations are never automatically replayed. An uncertain data mutation retains
the claim on close. The driver intentionally does not expose `verifyExclusiveOwnership`, so
its exclusive runtime mode cannot accidentally enable destructive GC. See the
[offline recovery procedure](../operations/s3-offline-recovery.md) before upgrades or recovery.

Shared admission initializes the marker conditionally and joins an existing compatible marker
without rewriting it. Normal shutdown never releases or changes a shared marker. Forced process
termination therefore does not prevent a later runtime from opening. A released exclusive claim
may transition to shared with `IfMatch`; an active claim first requires graceful release or
verified offline recovery. Shared namespaces cannot convert back to exclusive ownership.
Data and ownership formats remain unchanged. Concurrent shared writers remain experimental.
Control Head publication still uses CAS; immutable objects remain invisible until referenced by
a published Head. Reconcile unknown commit outcomes by transaction ID rather than replaying the
callback. Interrupted pessimistic transactions retain the existing lock/lease/fencing recovery
requirements. No global leases, heartbeats or automatic exclusive takeover are introduced.

`S3OwnershipRecovery` provides separate inspection, read-only validation and administrative release.
Administrative release requires a driver explicitly configured with `ownership: "exclusive"`;
default shared ownership has no global claim to recover after abrupt termination.
Supply the inspected ETag, explicit offline isolation/quiescence confirmation and a Core integrity
verifier (`verifyOfflineRecovery`) before release. The CLI exposes `ownership:status`,
`ownership:recover --dry-run`, and `ownership:recover --expected-version '<etag>' --confirm-offline --yes`.
Recovery preserves the original namespace and every data object; it conditionally changes only
the ownership record to `released` with a new nonce. Failed evidence checks retain reconstruction
as the fallback. Ambiguous mutations are not retried, and ETags/confirmation do not fence old writers.

Administrative verification reads every physical object with four workers, using the driver's
shared read-buffer budget. Internal limits remain 100,000 inventory objects and 32 MiB of inventory,
with a 15-minute verification deadline; normal Core traversal budgets still apply. Inventory
duplicates, missing objects, changed ETags and corrupted payloads fail closed. Tombstones receive
full fixed-size envelope validation, rather than treating a missing GET as a tombstone. Cancellation
stops admission and drains current work before closure; conditional publication, once admitted,
awaits its existing request deadline. The CLI prioritizes cleanup failure and unknown outcomes
over cancellation, in human-readable and JSON diagnostics.
