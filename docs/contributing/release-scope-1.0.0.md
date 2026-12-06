<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Duraxis 1.0.0 scope and release readiness

Reviewed on 2026-12-05 (America/Sao_Paulo). This is the authoritative current release contract.
It supersedes the release criteria in the [historical hardening report](../engineering-reports/security-hardening-1.0.0.md),
whose original findings and measurements remain unchanged. A scope decision is not a publication
or proof of provider qualification. The final recommendation and execution evidence appear below.

The implemented safeguards enforce the intended single-owner S3 topology, retain atomic publication and outcome evidence, prohibit destructive S3 GC, and preserve concurrent application transactions. Local validation passes. Publication remains NO-GO until the external qualification below is established.

**The embedded database framework for TypeScript.**

**Your application. Your storage. Your database.**

## Supported contract and capability boundaries

| Capability                                                                                | Target 1.0.0 status | Enforced boundary                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Core, atomic publication, optimistic transactions, concurrent requests/transactions       | Stable              | Immutable preparation and authoritative conditional control-head publication; existing resource admission and conflict validation                                                    |
| Pessimistic document transactions                                                         | Stable              | Existing supported operation set, record ownership, fencing and conditional terminal publication; unsupported operations explicitly reject                                           |
| B+Tree, planning, native joins/aggregates, streaming                                      | Stable              | Bounded reads, traversal admission, explicit corruption/resource failures and iterator lifetimes                                                                                     |
| ORM, NestJS, migrations, CLI, public package surfaces                                     | Stable              | Shared Core/storage contracts; CLI administrative commands also require namespace ownership                                                                                          |
| Memory                                                                                    | Stable              | Volatile, process-local storage and safe exclusive local GC                                                                                                                          |
| Disk                                                                                      | Stable              | Exclusive trusted directory; ordered object/journal synchronization and recovery; safe exclusive local GC                                                                            |
| Amazon S3                                                                                 | Stable              | Provider qualification pending. One active owning storage runtime per encoded namespace; non-expiring remote conditional claim; concurrent application transactions remain supported |
| S3 read-only recovery/inventory                                                           | Stable              | Explicit `recoveryReadOnly: true` rejects every put/delete and never claims or releases ownership; reconstruction requires a stopped source                                          |
| Shared-engine S3 operation                                                                | Experimental        | Deliberate `experimentalMultiRuntime: true`; same stable V1 layout, shared marker cannot join an exclusive owner; CAS/integrity protections remain mandatory                         |
| Destructive S3 GC, including caller-declared exclusivity                                  | Unsupported         | No S3 `verifyExclusiveOwnership` capability; Core rejects destructive GC before storage I/O; standalone collector also rejects before deletion                                       |
| Distributed GC, snapshot pins, preparation protection, reclamation epochs                 | Planned             | No stable API enables shared reclamation, so absence cannot authorize deletion                                                                                                       |
| HA, automatic failover, replication, horizontal engine scaling, multi-region coordination | Unsupported         | No claim that the stable runtime can be automatically replaced after lease expiry                                                                                                    |

“Stable” in the target-status column identifies intended release scope subject to the validation and qualification
gates here, not an assertion that unpublished packages are already stable. All nine public
packages are proposed together by a major Changeset; root and storage-testkit remain private.
Do not publish while the recommendation is NO-GO.

Isolation remains the documented snapshot/dependency/record contract. This release does not claim
SERIALIZABLE isolation or universal hardware power-loss certification. Standard JSON documents,
StorageDriver, modular package boundaries, and conditional publication remain intact.

## S3 ownership and physical namespace isolation

The default physical root is `__duraxis_stable_v1/<base64url(normalized-prefix)>/`, with `_` for
an empty prefix. Data lives in `data/`; the sibling `runtime` object is a stable V1 protected
ownership record. Prefix normalization appends `/` exactly as before. Encoding each complete
prefix as one path segment makes even nested configured prefixes disjoint. Physical S3 key
limits still apply after encoding; use short namespace identifiers. IAM must authorize the
**encoded physical root**, including `runtime`, rather than the old literal prefix.

Before its first data access, the driver reads the namespace's protected stable V1 runtime marker.
An initialized exclusive namespace can be acquired only from a released marker through conditional
ETag replacement. Active or interrupted owners never expire. A fresh namespace is admitted only
after bounded read-only inventories reject literal-prefix beta objects, the previous beta ownership
layout, and any unmarked current-root objects. No claim/data PUT occurs on incompatible storage.
The three admission prefixes have a 1,000-page ceiling each, 1,000 keys per page, and a shared
request deadline. IAM must permit these admission listings as well as read/conditional-put on
the encoded root; no mutation is attempted if listing authorization is unavailable. Failed admission is cached for that driver and fails closed.

A default claim is active with a fresh random nonce. `close()` closes admission, drains every
admitted storage operation and conditionally releases ownership. Closed owners cannot publish.
Interrupted processes and nonconflict mutation errors retain the claim; HTTP cancellation is not
proof of remote completion. There is no clock/PID-based remote takeover or forced in-place recovery.
Core also rejects simultaneous database runtime reuse of the same driver. Concurrent application
requests and transactions within the owning runtime remain supported.

Experimental mode uses the **same stable V1 layout and envelope**, with a permanent shared marker.
Concurrent explicit experimental participants may join that marker. An experimental participant
cannot join an active/interrupted exclusive owner, and default mode cannot steal a shared marker.
A cleanly released exclusive marker can be conditionally transferred to either configured topology.
No mixed beta/stable format, conversion, metadata downgrade or integrity bypass is implemented.
Read-only recovery requires an existing validated stable marker; it never acquires/releases it and
rejects all source mutations. Privileged external storage writers remain outside the trusted
writer threat model. IAM protects the encoded namespace root and ownership record.

## Evidence-based disposition of historical findings

Every row records the original failure, affected implementation, safeguards, evidence, remaining
limits and release effect. Tests below refer to repository paths; historical evidence is linked
above. “Resolved” concerns the original vulnerability, not proof of every possible deployment.

| Finding / original failure and affected functionality                                                       | Current implementation and safeguards                                                                                                                                                                                | Supporting regression evidence                                                                                                                                                                                                                                                                              | Classification / 1.0.0 effect / remaining work                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DUR-SEC-001: Disk ancestor entries/rotation boundaries could be published without required synchronization  | Objects fsync before rename and directory fsync; journal fsync before acknowledgement; ancestor/shard sync, rotated journal fallbacks, poisoned uncertain writer                                                     | `storage-disk/src/__test__/async-disk-storage.driver.spec.ts`: actual child termination at creation/object/journal/rotation and database/GC boundaries; `physical-security.spec.ts`: injected EIO at five write boundaries preserves prior acknowledged bytes/outcomes; closed full-directory backup/reopen | RESOLVED for corrected ordering; deployment durability QUALIFICATION PENDING. No known reproduced defect deferred. Process termination differs from power loss; arbitrary filesystem/device certification is not a universal release gate |
| DUR-SEC-002: remote active snapshots and unpublished preparations were absent from shared reclamation marks | S3 never grants destructive GC authority, even under exclusive runtime ownership or experimental opt-in. Core fails before I/O; local GC retains verified exclusive ownership and quiescent snapshot/operation gates | `runtime-ownership.spec.ts`, `s3-concurrency.spec.ts`, Core `maintenance-production.spec.ts`, `outcome-recovery.spec.ts`                                                                                                                                                                                    | MITIGATED by enforced exclusion; shared destructive operation NOT APPLICABLE TO STABLE SCOPE. Distributed pinning/preparation/reclamation are FUTURE ENHANCEMENTS, not required fixes for reachable deletion. Storage growth remains      |
| DUR-SEC-003: compactable history could erase authoritative transaction outcomes                             | Checksummed COW outcome root published in same CAS as data/terminal ownership cleanup; checkpoints/GC retain evidence                                                                                                | Core `outcome-recovery.spec.ts`: committed/aborted/unknown, response loss, checkpoints, GC, reopen; S3 reconstruction and real child-crash outcome regression                                                                                                                                               | RESOLVED. Indefinite terminal evidence retention is an ACCEPTED OPERATIONAL LIMITATION; no expiry/pruning promise                                                                                                                         |
| DUR-SEC-004: unbounded history/error references and complete index maps                                     | Hierarchical traversal/working-memory/read/request/reference/error/deadline limits; streamed consistency comparison; cancellation retains admission until uncooperative I/O drains                                   | Core `security-hardening.spec.ts`, `traversal-cancellation.spec.ts`, `resource-governance.spec.ts`, `document-safety.spec.ts`                                                                                                                                                                               | RESOLVED for recorded bounded-path defects. RSS is not exactly bounded by estimates; exhaustive adversarial testing is FUTURE ENHANCEMENT, not a substitute for fixing a known bypass                                                     |
| DUR-SEC-005: queued mutation bytes/conditions/options could change during awaits                            | Synchronous capture, detached configuration, rejected shared-memory backing, bounded queued copy admission                                                                                                           | Shared storage conformance, `storage-memory` configuration tests, Core document/input security regressions; new ownership await occurs after synchronous mutation encoding                                                                                                                                  | RESOLVED under trusted application callback/accessor contract. No JS sandbox claim                                                                                                                                                        |
| DUR-SEC-006: Disk stat/read race and unconstrained physical read                                            | Same bounded descriptor, no-follow where available, regular-file/link/inode/length/digest checks                                                                                                                     | Disk `physical-security.spec.ts`: aliases, payload/length corruption, truncation and oversize; existing platform jobs                                                                                                                                                                                       | RESOLVED in trusted-root model; platform qualification pending. Privileged ancestor/mount manipulation is outside supported threat model, not represented as protected                                                                    |
| DUR-SEC-007: S3 state/identity/header were outside payload digest                                           | Physical stable V1 protects state, random identity, namespace and lengths with payload/header SHA-256; metadata agreement, conditional opaque ETag publication, unknown-outcome handling preserved                   | S3 `s3-envelope.spec.ts`, `s3-http.spec.ts`, `s3-storage.driver.spec.ts`; new ownership and process-crash cases                                                                                                                                                                                             | Original integrity defect RESOLVED; real AWS ownership/SSE/conditional behavior QUALIFICATION PENDING and blocks final S3 release approval. Fake/HTTP is not AWS evidence                                                                 |
| DUR-SEC-008: malformed trees/traversal could accumulate unbounded refs/errors or swallow resource failure   | Byte/structural validation, bounded visited/ancestor state and diagnostics, explicit interruption propagation, byte-aware splits/root collapse                                                                       | Core `indexes/__test__/bptree-security.spec.ts`, B+Tree generated Map differential suites, malformed-node/codec tests                                                                                                                                                                                       | RESOLVED for recorded defects, no known reproduced structural defect deferred. Formal proof, automatic shrinking and larger seed corpus are FUTURE ENHANCEMENTS                                                                           |
| DUR-SEC-009: one HEAD per listed S3 object amplified inventory                                              | LIST-only unverified physical inventory for dry-run; bounded page size/count/admission/cancellation; logical listings retain protected HEAD interpretation                                                           | `s3-inventory.spec.ts` asserts LIST with zero HEAD for inventory, bounded Core dry-run requests; `s3-storage.driver.spec.ts` pagination/limits                                                                                                                                                              | Unbounded paths MITIGATED by limits; bounded logical N HEAD requests is an ACCEPTED OPERATIONAL LIMITATION. Faster logical listing is FUTURE ENHANCEMENT. Distributed GC is not a performance prerequisite                                |
| DUR-SEC-010: signing-only cursor documentation contradicted authenticated encryption                        | AES-256-GCM cursor V1, namespace/key ID/version authentication, query binding, TTL, key admission/rotation                                                                                                           | Core cursor/keyring/tamper/query/namespace/expiry tests; current cursor specification                                                                                                                                                                                                                       | RESOLVED. Persist keys for restarts; synchronize clocks for expiry semantics                                                                                                                                                              |
| DUR-SEC-011: missing OS/security/release gates                                                              | Pinned actions/frozen installs, Linux and Windows checks, extended package/coverage tests, dependency audit, Gitleaks, protected OIDC publish job and exact-SHA eligibility                                          | `scripts/ci/*.test.mjs`, `scripts/check-release-security.mjs`, local validation recorded below                                                                                                                                                                                                              | Internal implemented controls MITIGATED; remote CI run results, branch/environment controls, npm bindings and future provenance QUALIFICATION PENDING. Never infer account configuration from YAML                                        |

No known reachable corruption, wrong outcome or uncontrolled exhaustion is intentionally accepted.
A new reproducible failure in stable scope is an OPEN RELEASE BLOCKER regardless of this table.
The claim protocol is deliberately conservative: availability after uncertain shutdown is traded
for preventing unsafe transfer; it is not a distributed lease/failover system.

## First stable baseline, backup and recovery

**All 0.x releases were beta releases. Duraxis 1.0.0 establishes the first stable public API and
the first official persistence baseline.** Each internal versioned persistence family starts at
V1 with an unambiguous stable identity. See the [format inventory](../architecture/physical-formats.md)
for binary magic, JSON identities, required fields, scalar encodings and supported rejection rules.
Package versions, UUID variants, crypto algorithms, transaction generations, fencing tokens and
migration sequence IDs remain independent. Public APIs follow semantic versioning from 1.0.0;
future incompatible formats require explicit increments and deliberate documented migrations.

No compatibility with beta databases, layouts, metadata or cursors is required. Stable deployment
uses a fresh directory or S3 namespace. Disk validates its synchronized stable marker before
journal recovery or cleanup. S3 admission rejects old/unmarked storage without writing a claim.
Stable identities prevent colliding beta V1 counters from being accepted. Data-only Control Head
conversion, missing outcome-root variants, optional legacy lease counts, beta history-based outcome
fallback, raw-key cursor aliases and beta-layout reconstruction paths are removed. No beta migration
tool or speculative future conversion framework is provided. Current-format journal rotation
fallbacks remain because they preserve stable V1 crash recovery rather than beta compatibility.

There is no universal logical database export/import API. ORM `exportSchema` exports schema,
not data or authoritative transaction evidence. For stable V1, Disk's closed-directory backup
copies the marker, journals and objects and is validated by restoration/reopen tests. S3 recovery
streams stable logical objects through protected reads and conditional writes to a fresh V1
namespace, preserving catalog/history/ownership/outcome objects. The source must be quiescent;
verify byte equality, integrity, history, outcome IDs and application data before cutover. See the
[stable offline recovery procedure](../operations/s3-offline-recovery.md). Raw physical copies to
another S3 key/bucket fail namespace binding. Failed reconstructions are never traffic targets.

Beta compatibility tests were replaced with refusal/immutability tests; no transaction, integrity,
fencing, resource, recovery or stable restoration guarantee was removed to simplify the baseline.
Node >=24.15.0, pnpm >=12.16.1 and aligned Nest peer majors remain unchanged. The coordinated major
Changeset still proposes exactly nine public packages, while private workspaces remain private.

## Operational limits and performance

S3 has no destructive GC or tombstone expiration. Current/history/outcome objects, superseded
COW pages, abandoned preparations and versioned bucket history accumulate. Outcome evidence is
retained indefinitely. Monitor bucket bytes/object count/versioned bytes, driver I/O metrics,
request failures/unknown outcomes, latency, inventory counts and dry-run candidate trends. Inventory
is bounded progress information, not permission to delete. Never apply indiscriminate lifecycle
expiration to database-managed objects, claims or evidence.

Fresh namespace admission adds one bounded marker GET, three read-only inventory sequences and
one conditional marker PUT before the data request. A graceful reopen adds one marker GET and
conditional replacement. Graceful release adds one conditional PUT. There is
no claim polling, renewal timer or per-transaction ownership request. Data request counts after
acquisition retain the existing protocol; mutations still use conditional writes. Claim requests
are visible in service metrics, not included in the driver's logical data counters. One released
claim object remains per namespace. Namespace encoding increases physical key length.

Read-only reconstruction costs LIST + HEAD per physical source entry, GET per live entry,
conditional target PUT and verification GET; it keeps only one object/page in application memory
and uses existing admission limits. It copies retained history and evidence, so it is not claimed
to compact all obsolete storage. Copying only a proven reachable set would require a separate
qualified exporter. Prior benchmark regressions remain in the historical report; no new throughput
or AWS-cost claim is inferred from the regression suite.

## Roadmap: additional capabilities

- Distributed snapshot pinning and preparation protection covering all data/control publishers.
- Distributed reclamation epochs and GC, with current/prepared/outcome roots protected across stale
  participants; qualification must precede enabling deletion.
- Multi-instance qualification, stronger coordination, optional failover/replication and multi-region
  research, without weakening stable conditional publication.
- Request-count and traversal performance improvements, differential corpus expansion and realistic
  workload capacity testing; preserve bounds and report regressions.
- Operational tooling for verified reachable-set export/import, backup manifests, growth dashboards,
  explicit evidence-retention policies and restoration rehearsals.

No dates are promised. None of these plans authorize an unsafe supported operation today.

## Implementation changes and validation evidence

This revision removes beta compatibility across the repository. Production changes include stable
family identities/versions, strict Control Head and outcome decoding, strict lease counts and
terminal evidence, mandatory stable migration identities, keyring-only cursor configuration,
Disk fresh-directory admission, one S3 layout for all modes and bounded namespace admission.
The historical reports and benchmark measurements remain unchanged. All nine package READMEs,
current architecture/storage/transaction/security/operational docs, API references, website
manifests and the coordinated major Changeset are updated for the first stable lifecycle.

Regression coverage now explicitly tests stable V1 round trips and beta identity collisions,
no-write rejection of unmarked Disk/S3 storage, unsupported ownership/cursor/schema/history
representations, preserved current-format journal/process recovery, stable backup/restoration,
transaction outcomes, concurrent transactions and experimental ownership boundaries. Beta conversion
acceptance fixtures have been replaced with safe refusal tests; recovery of current V1 interrupted
writes remains covered. The actual final execution results are recorded below.

## Remaining blockers and release recommendation

Distributed GC, snapshot pinning, distributed preparation protection, replication and failover
remain outside the stable contract; beta compatibility is also outside its acceptance criteria.
Known failures inside stable scope remain blockers and cannot be relabeled as planned features.
No package publication, version application, push or remote release is authorized by this work.

**NO-GO for publication until external qualification is available:** real Amazon S3 ownership,
conditional-write/SSE and restoration testing in a dedicated authorized environment; successful
current required remote CI including Windows; administrator verification of branch/environment
protections, required checks, secret push protection and all nine npm Trusted Publishing bindings.
Local fake/SDK HTTP tests cannot establish AWS behavior. Published provenance requires a separately
authorized future publication. Universal hardware power-loss certification is not a 1.0.0 prerequisite;
deployment-specific durability claims remain limited by actual filesystem/device evidence.

## Actual final validation of the first stable baseline

Executed on Linux x64 with Node v26.13.1, pnpm 12.16.1 and `VITEST_MAX_WORKERS=2`.
The [machine-readable execution evidence](release-validation-1.0.0.json) contains command exit
codes/durations, the full modified-file inventory, production/test/tooling/workflow hashes, exact
skipped-test names and raw stress metrics. Detailed logs remain under `.cache/release-v1/`.

| Required command              | Actual result                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------ |
| `pnpm format:check`           | Passed; final documentation formatting rechecked                                                 |
| `pnpm build`                  | Passed, including declarations and all workspace packages                                        |
| `pnpm typecheck:only`         | Passed                                                                                           |
| `pnpm test:run`               | 872 passed, 46 skipped, zero failures; 82 files passed, one live suite skipped                   |
| `pnpm validate:manifests`     | Passed; nine public packages, private workspaces preserved                                       |
| `pnpm validate:artifacts`     | Passed                                                                                           |
| `pnpm pack:check:built`       | Passed; nine tarballs plus external ESM/CommonJS/TypeScript/CLI/ORM/NestJS/migration consumption |
| `pnpm validate:docs`          | Passed; catalog, links and ten validator tests, repeated after V1 website schema updates         |
| `pnpm validate:docs:examples` | Passed; ten executed examples, twelve README blocks and CLI/server/migration lifecycle fixtures  |
| `pnpm changeset:status`       | Passed; coordinated major Changeset for exactly nine public packages                             |
| `pnpm validate:release`       | Passed; another complete 872-passed/46-skipped run and package installation checks               |

The primary test command also emitted a JSON report for independently counted skip reasons.
**45 tests** require explicit live S3 opt-in and a dedicated authorized environment, which were
unavailable. **One existing Disk test** covers unsupported automatic recovery on other platforms
and is intentionally not applicable on Linux. No new skip was added in this revision.

Extended validation passed: all five CI policy/eligibility tests, release-security policy,
dependency auditing with no reported advisories, checksum-verified Gitleaks installation,
full-history and repository-file secret scans with no leaks, the 500-iteration reliability soak,
and four-client/50-round optimistic and pessimistic concurrency stress. The soak finished with
zero current tracked resource reservations; actual RSS/heap growth is retained in the artifact.
Optimistic stress produced 200 independent commits without conflicts and 50 contended commits
with 150 expected conflicts; pessimistic stress completed 200 commits in each workload.

Coverage also passed on the final production code: **872 passed, 46 skipped**; statements 81.68%,
branches 75.09%, functions 86.34%, lines 84.87%. No threshold or assertion was reduced.
The new format suites contribute sixteen positive/negative cases across Core, Disk, S3 and
migrations. Beta conversion acceptance cases were replaced with rejection and immutability
coverage, and beta-layout reconstruction variants were removed. Existing stable transaction,
recovery, corruption, native query, ORM/NestJS/CLI and migration assertions remain enabled.

All reviewed historical engineering reports and measured benchmark result files were verified
byte-for-byte unchanged against HEAD. Current-format journal rotation and valid-data query
fallbacks remain functional. UUID v4/v7, AES-256-GCM, the AWS SDK v3 and TypeScript's legacy
decorator mode are external language/algorithm/protocol identifiers, so they were not renumbered.
Website content, sitemap and navigation now establish their owned schema baseline at V1 too.

Stable identities add JSON/page bytes and fresh S3 admission adds bounded read-only requests.
These can affect page splits and startup latency; historical beta throughput numbers do not
qualify stable V1 capacity. Warm storage operations add no namespace polling/renewal traffic.
Storage growth, indefinite transaction-evidence retention, conservative claim retention and
qualified offline reconstruction remain the operational limitations described above.

**No known reproduced internal release blocker remains intentionally deferred within this
contract. Final recommendation: NO-GO pending the external qualification gates above.**
Beta compatibility, automatic conversion and distributed reclamation are not release criteria.
The major Changeset remains unapplied; no packages were published or remote actions performed.
