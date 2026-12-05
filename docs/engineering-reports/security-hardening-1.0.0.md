<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Duraxis 1.0.0 security hardening

Work began on 2026-12-02 and continued on 2026-12-03 (America/Sao_Paulo). Baseline:
`76c8a959b0d47288867d4df5a8e02066ba8e8340`, initially clean. Measurements and tests run on
Linux/WSL2, Node v26.13.1, pnpm 12.16.1. Package engine requirements remain unchanged.

**This is not a completed 1.0.0 hardening implementation or release approval.** Distributed
snapshot pinning/preparation protection and destructive shared-storage reclamation are unfinished.
That is an internal implementation gap, not an external dependency or an administrative blocker.
Shared destructive GC stays disabled. No package version was published, no changes were pushed,
and no remote release was created.

## Finding disposition

| Finding     | Validation against baseline                                                     | Classification     | Release blocker                                                                           |
| ----------- | ------------------------------------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------- |
| DUR-SEC-001 | Confirmed missing ancestor synchronization and insufficient rotation boundaries | PARTIALLY RESOLVED | Yes: persistence fault coverage and deployment power-loss qualification remain incomplete |
| DUR-SEC-002 | Confirmed absence of remote snapshot/preparation protection                     | PARTIALLY RESOLVED | Yes: distributed reclamation protocol is not implemented                                  |
| DUR-SEC-003 | Confirmed status lookup depended on compactable history                         | RESOLVED           | No for the implemented outcome protocol; growth policy is explicit below                  |
| DUR-SEC-004 | Confirmed unbounded history/error paths and complete index maps                 | PARTIALLY RESOLVED | Yes: complete adversarial resource/cancellation matrix still requires qualification       |
| DUR-SEC-005 | Confirmed queued Disk input ownership and mutable Memory configuration          | RESOLVED           | No within the documented JavaScript ownership contract                                    |
| DUR-SEC-006 | Confirmed stat/readFile path race and insufficient physical bounds              | RESOLVED           | Cross-platform execution still pending; threat model is limited below                     |
| DUR-SEC-007 | Confirmed state/identity/header outside payload checksum                        | RESOLVED           | Live provider qualification remains pending                                               |
| DUR-SEC-008 | Confirmed unbounded visited references/errors and resource-error swallowing     | PARTIALLY RESOLVED | Yes: broader property/fault qualification remains required                                |
| DUR-SEC-009 | Confirmed one HEAD per listed physical key                                      | PARTIALLY RESOLVED | Logical listing amplification remains; shared GC integration is unfinished                |
| DUR-SEC-010 | Confirmed outdated signing-only documentation; AES-GCM already implemented      | RESOLVED           | No for documentation and key admission                                                    |
| DUR-SEC-011 | Confirmed Linux-only full CI and missing scanning gates                         | PARTIALLY RESOLVED | Yes: OS jobs, remote publishing settings and attestations need verification               |

No finding is classified as a false positive merely because a safe restriction already existed.
An unfinished implementation is not classified as resolved. Acknowledged transactions continue to
use standard JSON documents and the existing modular StorageDriver abstraction.

## DUR-SEC-001 — Disk persistence

Affected files: `packages/storage-disk/src/async-disk-storage.driver.ts`, `disk-format.ts`, Disk
README, `async-disk-storage.driver.spec.ts` and `physical-security.spec.ts`.

Recursive mkdir did not synchronize every parent containing a new directory entry. The previous
layout also allocated one directory for every key. The new layout uses at most 256 hash shards,
with `<key-hash>.<version>.obj` filenames. Root creation synchronizes missing ancestors; object
and shard entries become durable before journal publication. A bounded per-driver cache avoids
repeating shard creation synchronization. Each object rename still synchronizes its parent.

Ordering is object write → object fsync → rename → containing-directory fsync → journal write →
journal fsync → success. Compaction fsyncs the candidate, renames the old journal, synchronizes
the root, installs the candidate, synchronizes the root, then removes the previous journal.
Recovery synchronizes promoted names before removing fallbacks and refuses an incomplete rotated
journal. Journal uncertainty poisons the writer until reopen. Obsolete-file cleanup failures are
counted in metrics rather than changing the acknowledged transaction's outcome.

`durability.synchronizationProtocol` reports accepted sync operations; `powerLossGuarantee`
explicitly reports `filesystem-dependent` or `unsupported`. `requireDirectorySync` fails when the
requested directory guarantee is unavailable. POSIX permission errors are not silently downgraded
to unsupported sync. On macOS, libuv may attempt stronger flushes and fall back; Duraxis cannot identify the fallback
from a successful Node call or certify hardware behavior. Metrics expose attempted
file/directory sync operations and obsolete-cleanup failures.

Process-termination tests now include shard creation/sync and candidate/previous/current journal
rotation boundaries, alongside existing object/journal publication, database commit and GC
termination tests. These are **process crashes**, not simulated power loss. Complete injected
syscall-failure coverage for every initialization/recovery boundary and actual power-loss tests
have not been established. Hardware/filesystem qualification cannot be inferred from this WSL2
run. The old per-key physical layout is intentionally not reopened by the new adapter: export
standard JSON with its matching 0.x adapter before upgrading.

## DUR-SEC-002 — Shared reclamation

Affected audit paths: GarbageCollector, storage coordination, snapshot acquisition/lifetimes,
CommitCoordinator preparation cache, RecordLockManager publication, OwnershipTables,
checkpointHistory and S3 tombstone operations.

The existing refusal to delete on storage without verified exclusive ownership remains intact.
Age does not override this gate. Local GC protects active snapshots/operations and ownership is
verified before destructive actions. Shared dry runs gain a bounded physical inventory but gain
no authority to delete. No reader lease, generation pin or preparation marker is claimed to exist.

A safe implementation must cover ordinary snapshots, cached immutable reads, unpublished data
and index pages, cached commit candidates, ownership-table candidates, checkpoint/outcome roots,
delayed CAS publications and all metadata publishers. A remote reader pin alone does not protect
prepublication objects. A writer can currently reuse a candidate when only control state changes;
a reclamation epoch must invalidate or explicitly protect such candidates. Fencing only a data
publisher would leave ownership and maintenance publications uncovered. Clock-skew assumptions,
monotonic local expiry, lease revocation, participant cleanup and concurrent/interrupted collector
behavior require an integrated protocol and deterministic tests before removing the gate.

Local expiry now checks monotonic time at API/storage access even if a paused process has not yet
run its timer callback. This closes a local lifetime gap, but does not implement distributed
pinning. GC concurrent with remote active readers/preparation and recovery after participant
expiration remain unfulfilled acceptance criteria. No external infrastructure is necessary to
continue that implementation; it is unfinished repository work.

## DUR-SEC-003 — Transaction outcomes

Affected files: `recovery/outcome-table.ts`, `commit/manifest.ts`, `commit-coordinator.ts`,
`publish-control-head.ts`, `record-lock-manager.ts`, `recovery-manager.ts`, database methods,
reachability scanner and `outcome-recovery.spec.ts`.

A COW B+Tree stores transaction identity and terminal evidence. Its `outcomeRoot` is checksummed
inside the authoritative control head. The same CAS publishes data, ownership revocation and
committed evidence. A speculative outcome page is not committed evidence unless reachable from
the authoritative root. CAS failure and response loss create no second publication window.
Checkpoints add their own evidence while preserving prior outcomes. GC marks the current outcome
root. Ownership cleanup copies terminal evidence into this index in the same CAS that removes
old receipts, so expiry and cleanup cannot turn committed/aborted evidence into its opposite.

Retention policy: **indefinite** for indexed publication and terminal evidence; no time-based
pruning API is implemented. Storage grows with transaction count. COW intermediate pages can be
reclaimed under supported exclusive GC, while live outcome leaves remain reachable. Existing
transient in-memory/idempotency receipts retain their original expiry behavior. Missing or expired evidence yields UNKNOWN. Storage availability/corruption errors propagate
explicitly and never establish NOT_COMMITTED. Optimistic read-only transactions
publish no durable identity. Imported pre-index identities are not retroactively indexed.

`getCommitStatus` returns committed/not_committed/unknown; `resolveCommitOutcome` returns the
uppercase equivalents. Ordinary indexed lookups avoid linear history and unnecessary idempotency
metadata scans. Tests cover 80 commits across checkpoint, physical GC and a fresh instance;
lost successful-publication response followed by checkpoint; bounded lookup reads; unknown IDs;
and aborted evidence surviving ownership removal. Existing independent S3 writer, stale fencing,
rebase, schema, foreign-key, batch, join, ORM/NestJS and ambiguous-publication tests remain required.

## DUR-SEC-004 — Recovery and administrative budgets

Affected files: `resources/traversal-budget.ts`, RecoveryManager, database verification methods,
commit record reader, reachability scanner, IndexConsistencyChecker, GarbageCollector and tests.

Traversals now admit working memory hierarchically, bound reference encounters, storage requests,
cumulative read bytes, individual reads, depth, duration and error accumulation, and carry a
live cancellation signal. Resource exhaustion and cancellation propagate independently of
corruption. Reads check monotonic deadlines before/after I/O. Cancellation can return while an
uncooperative I/O drains; its admission stays held until completion. Limits apply to traversal
work; normal database snapshot acquisition still has its ordinary operation admission/lifetime.
Memory estimates are not a hard V8 heap/RSS cap.

Commit reads are capped at 2 KiB before materialization. `verifyHistoryPage` supports bounded
administrative continuation without retaining a complete history; pages report checked/next/head.
A continuation is not a cryptographic proof of full coverage. Missing references after maintenance
fail explicitly. Whole-history verification remains bounded and fails instead of pretending a
partial traversal verified the database. Index consistency streams expected membership and actual
cardinality, replacing two complete maps with a bounded node cache and additional indexed lookups.

Tests cover memory/read/reference exhaustion, cancellation, ignored cancellation with retained
admission, monotonic expiry before delayed timers, and incremental seven-record verification.
The exhaustive matrix of interrupted recovery, custom unresponsive adapters, concurrent checkpoint
continuations and all public administrative APIs is not complete. This finding remains partial.

## DUR-SEC-005 — Mutable inputs

Affected packages: storage contract/testkit, Memory, Disk and S3. Built-in adapters capture write
conditions and mutation bytes before asynchronous suspension. Disk reserves queued operations
and bytes before copying; copied queued data has a 256 MiB default aggregate ceiling. S3 already
encoded data before asynchronous metadata checks; it now captures condition scalars as well.
Memory executes mutations synchronously before returning its Promise and now detaches options.
Disk options are captured before root-creation awaits; S3 detaches supported client/credential
configuration. Read/iteration options are captured while AbortSignal remains live.

Intrinsic typed-array getters normalize byte length, offset and backing memory without a payload
copy, so shadowed properties cannot bypass limits or hide shared backing memory.
SharedArrayBuffer-backed storage inputs are rejected: a normal copy does not establish an atomic
snapshot against concurrent shared-memory writers. Streaming options are captured at first
iteration. No general deep clone of configuration, documents or payloads is introduced.

Shared conformance tests mutate Buffer bytes and put/delete conditions immediately after calls,
assert original persisted bytes/CAS decisions, and reject shared memory. Memory configuration
mutation is tested independently. Key configuration also rejects invalid/coercible/shared buffers
before copying. Application-supplied callbacks/accessors remain trusted application code.

## DUR-SEC-006 — Disk read bounds and confinement

Disk opens a descriptor with no-follow/nonblocking flags where supported; validates regular-file
type, one link, inode identity and exact envelope/payload lengths; and reads no more than admitted
payload plus bounded metadata, in chunks of at most 64 KiB. Metadata and bytes use the same opened
file. No-follow opens reject final symlinks where supported; other platforms check the path before
reading. A final exact inode/path check also validates observed size and nanosecond timestamps,
so a redundant descriptor stat is unnecessary. Small admitted objects use one bounded read;
larger objects preflight the header before allocation.
Digest, journal identity and exact lengths are checked before returning data. Missing, malformed,
truncated, oversized and corrupted objects fail; cancellation is checked between reads.

Tests exercise corrupted lengths/payloads, truncation, oversizing, hardlinks, symlinks and directories.
The trusted root and its ancestors must not be concurrently controlled by an external writer.
Node's portable path API does not establish openat-style confinement against a privileged attacker
swapping intermediate directories, reparse points or mounts. There is no claim of such protection.
Cross-platform execution of the new cases is still pending CI.

## DUR-SEC-007 — S3 integrity

Physical format 2 protects version marker, live/deleted state, payload length, random 256-bit
version identity, bucket/key binding, payload SHA-256 and header SHA-256. Its 152-byte header is
also repeated in metadata for protected HEAD interpretation; GET checks exact header agreement
and payload integrity. Tombstones require empty payloads. Every mutation creates a unique physical
body, preserving opaque ETag-based CAS and ABA protection without assuming an MD5 ETag. This
continues to work with encryption-specific opaque ETags when the provider honors conditional
requests. No metadata-only secondary publication is introduced.

Content-Length and actual stream consumption use the same admitted bound; truncated streams and
underreported lengths fail rather than bypassing aggregate buffer admission. This is corruption
detection, **not authentication against arbitrary privileged bucket writers**. Such a writer can
recompute hashes. Format 1 objects are rejected; mixed-version writers are unsupported.

Tests flip every physical byte, check namespace/state binding and truncation, mutate metadata
state across GET/LIST/CAS/delete, exercise ABA and lost responses, and use real SDK HTTP requests.
Live AWS/SSE behavior has not been run here.

## DUR-SEC-008 — B+Tree integrity

Validator and reachability traversal use bounded references, memory, depth, I/O, errors,
cancellation and deadlines. Ancestor pages and visited/error strings are admitted; child summaries
are retained incrementally. Missing/malformed nodes become corruption diagnostics, while resource
and cancellation failures propagate. Codec validation checks ordering/encodings/counts/page sizes;
structural validation checks cycles, duplicate references, separators, subtree ranges and leaf
depth. Occupancy follows the actual byte-aware algorithm: nonempty sparse pages are valid;
half-full occupancy is not incorrectly imposed on an algorithm that rebalances empty children.

New generated differential tests use xorshift seeds, 16 independently reproduced sequences,
inserts/overwrites/deletes, point lookups, ascending and bounded descending scans, count
splits, deletion of all existing keys in randomized order, merges and root collapse. The existing
600-operation Map comparison and separate byte-driven split regression remain. Adversarial cases cover ordering/counts/cycles/duplicates/
separators/missing nodes and all traversal budgets. The generated suite is not a formal proof,
and automated shrinking, a broader seed corpus and the full variable-size malformed-tree/depth
fault matrix are not complete; classification remains partial.

## DUR-SEC-009 — Request amplification

`StorageDriver.iterateInventory` is optional and returns explicitly unverified physical entries.
S3 supplies LIST-only inventory using ETag/timestamp fields already present in ListObjectsV2;
no mutable side index or multi-object protocol is added. Core uses it only for dry-run GC.
`physicalInventory: true` reports that candidate counts may include already-existing tombstones.
Logical listings retain HEAD checks so tombstone and protected metadata semantics remain intact.

The fake-transport regression measures 31 logical objects: logical listing uses 1 LIST + 31 HEAD;
physical inventory uses 1 LIST + 0 HEAD + 0 GET/PUT/DELETE. A Core dry run across object/index/commit
prefixes uses 3 LIST and no HEAD or PUT; reachable-object GETs remain necessary and are asserted.
This reduces maintenance request count rather than hiding it behind concurrency. Live price or
capacity savings are not inferred. Logical listings still have one HEAD per candidate, and safe
shared destructive GC is absent; the finding remains partial.

## DUR-SEC-010 — Cursors

AES-256-GCM version 4, random 96-bit nonce, 128-bit tag, SHA-256 legacy-key derivation, direct
32-byte keyring keys, authenticated namespace/key ID/version, HMAC query binding, generation,
15-minute default TTL and 16,384-character encoded bound are documented in
[cursor security](../operations/cursor-specification.md). The outdated claim of a separate signing-only mode is
removed. The legacy name `cursorSigningKey` is explicitly identified as encryption key material;
`cursorEncryption` is preferred for rotation. Invalid/coercible/shared keys fail at configuration
capture. Existing tamper, key rotation, namespace/query/generation, expiry and unknown-key tests
remain in place. Independent instances need shared persistent keys and synchronized clocks.

## DUR-SEC-011 — CI and release

CI now runs full validation/storage/process/package consumption on Linux and Windows,
with two test workers to bound test-runner memory. Existing platform exclusions and live AWS
opt-in are retained. All existing action pins and frozen installations remain. A read-only
security job performs dependency audit, checksum-verified pinned Gitleaks CLI scans and repository
release policy checks. Local secret scanning covers complete Git history and tracked/untracked
nonignored files; it does not scan node_modules or ignored local credentials as repository code.

OIDC and the protected npm environment remain scoped to the existing publish job; no publication
token, extra workflow permission or release action is introduced. Static release policy checks
cannot verify npm trusted-publisher bindings, environment reviewers, branch protection or secret
push protection. Those settings require administrators. Cross-platform jobs have been configured
but not executed from this Linux environment; future artifact attestations require an explicitly
approved future publish. See [release controls](../contributing/releasing.md).

## Publication and isolation invariants

1. **Atomic publication:** only the control-head CAS establishes a transaction. Data/index/commit
   pages and outcome evidence are prepared before it. `publishControlHead` is the single storage
   mutation helper used by CommitCoordinator, RecordLockManager and checkpointHistory.
2. **Snapshot consistency:** captured immutable roots define a reader's data. Local operation
   lifetime is enforced even before delayed timer callbacks. Remote pinning is absent, so remote
   reachability is not sufficient authority for reclamation.
3. **Record conflicts:** rebasing compares immutable primary references for observed/written
   keys. Observed absence is conservatively conflicting on generation change. Point conflicts
   and record locks remain granular; no new global transaction lock is introduced.
4. **Predicates:** observed predicates and live query contexts prohibit advancement across data
   generations. This is conservative conflict detection, not a claim of complete predicate locking.
5. **Rebase:** application callbacks are not replayed. Same-generation control changes preserve
   data roots; inconsistent generation reuse fails. Record/schema dependencies are revalidated.
   Schema changes depending on record work cannot silently advance.
6. **Lock ownership:** owner identity, active lease and fencing token must agree. Schema/foreign-key
   operations retain their existing conservative ownership/catalog conflict restrictions.
7. **Lease expiration:** expired local operations fail access; distributed ownership recovery
   retains its explicit clock-skew assumption. Expiration is not proof of a transaction outcome.
8. **Fencing:** ownership is validated against the loaded authoritative head whose storage version
   is used for publication. Transfer changes that version; a delayed old-owner CAS cannot succeed.
9. **Outcomes:** committed/aborted evidence is authoritative only through the same atomic control
   lineage. Missing evidence is UNKNOWN; cleanup/checkpoint cannot remove live indexed evidence.
10. **Reclamation:** all marks must complete within budget before deletion; current data, index,
    commit and outcome roots are protected. Destruction requires verified exclusive storage and
    quiescent cooperating operations. Shared deletion is forbidden until the missing protocol is
    integrated and tested. Object age alone never grants shared deletion authority.

This audit does **not** establish SERIALIZABLE isolation. Record, predicate, schema, foreign-key,
optimistic/pessimistic and integration test evidence does not replace a complete isolation proof.
Direct privileged storage writers and mixed-format engine participants are outside these guarantees.

## Execution evidence and performance

Baseline from an isolated worktree: **733 passed, 41 skipped**, 67 files passed/one skipped,
51.78 seconds. An earlier run overlapped source edits and is excluded from baseline evidence.
Final full regression: **795 passed, 45 skipped**, 55.35 seconds.
The four additional skips relative to baseline are new shared conformance cases within the
existing opt-in live AWS suite. No failing assertion was skipped or weakened. The other skips
retain their original live/platform requirements.

| Validation                                                                                  | Result                                               |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Workspace build and declaration generation                                                  | Passed                                               |
| All package type checks                                                                     | Passed                                               |
| Full Vitest suite                                                                           | 795 passed, 45 skipped; 73 files passed, one skipped |
| Nine public manifests, ESM/CommonJS/declaration targets                                     | Passed                                               |
| Nine npm tarballs and external ESM/CommonJS/TypeScript/CLI/ORM/NestJS/migration consumption | Passed                                               |
| Documentation links, versioned report filename, formatting, Changesets, diff whitespace     | Passed                                               |
| npm dependency audit                                                                        | No advisories reported                               |
| Full-history and repository-file Gitleaks scans                                             | No leaks reported                                    |
| Cross-platform CI execution, live AWS and power loss                                        | Not executed locally                                 |

The complete [machine-readable comparison](../../benchmarks/results/security-hardening-1.0.0.json)
retains three alternating baseline/current storage/maintenance runs, raw representative suite
output, build digests, request counts and memory/latency/allocation samples. Local logs and the
isolated baseline checkout remain under `.cache/security-hardening`. Source-overlapping or
CPU-overlapping exploratory runs are excluded from the performance comparison.

Custom suite: 300 keys, 256-byte storage values, 1,200 point reads, 20 batches of 20 mutations,
20 oldest-outcome lookups, ten history verifications/reopens and five dry runs. Table values are
median operations/second across three process runs; GC rows count complete invocations, not
objects. The initial destructive collection has one observation per process. p99.9 is deliberately
absent below 10,000 samples; p95/p99 from short runs remain coarse order statistics.

| Workload             | Baseline ops/s | Current ops/s |   Change |
| -------------------- | -------------: | ------------: | -------: |
| memory-put           |       143419.0 |      134550.5 |    -6.2% |
| memory-get           |       429046.4 |      410057.8 |    -4.4% |
| disk-put             |          779.6 |         781.5 |    +0.2% |
| disk-get             |         3977.7 |        1896.7 |   -52.3% |
| disk-compaction      |           30.2 |          26.7 |   -11.7% |
| disk-recovery        |            3.3 |           5.3 |   +60.5% |
| tree-put             |         2556.7 |        2563.2 |    +0.3% |
| tree-get             |        16366.5 |       16203.9 |    -1.0% |
| tree-validation      |          895.1 |         447.2 |   -50.0% |
| transaction-put      |          647.7 |         472.8 |   -27.0% |
| transaction-get      |         2304.6 |        2107.9 |    -8.5% |
| batch-20             |          135.2 |         114.3 |   -15.4% |
| outcome-oldest       |          162.6 |        1841.5 | +1032.8% |
| history-verification |          166.8 |          71.4 |   -57.2% |
| gc-dry-run           |           71.3 |          44.0 |   -38.2% |
| gc-destructive       |           59.0 |          22.5 |   -61.8% |

The meaningful regressions are retained and explained, not averaged away:

- Disk reads use a bounded descriptor protocol with exact inode identity and metadata checks.
  Investigation removed redundant metadata calls and combined small-object reads without
  lifting limits. The remaining roughly doubled warm small-read latency is material and needs
  deployment-specific capacity testing. Physical bytes read match baseline exactly for this
  workload: 641,560 bytes over 1,200 reads. Corrupt reads also count consumed physical bytes.
- First writes now perform 1,081 sync calls for 300 keys versus 900, because previously missing
  shard entries must become durable. Compaction performs 15 versus ten calls over five rotations.
  Fewer directories offset creation cost and improve measured reopen throughput. Extra syncs
  remain necessary for persistence ordering; they are not removed to improve benchmarks.
- Durable outcome indexing adds COW writes and reads. For 300 transaction writes, storage reads
  increase from 1,166 to 1,732. Twenty oldest-outcome lookups fall from 6,460 reads to 80. Evidence
  is retained indefinitely, so live-index storage grows; shared storage also retains speculative
  pages until the missing reclamation protocol is implemented.
- Bounded history/tree verification adds hierarchical admission, deadline/cancellation checks,
  visited accounting and retained-page accounting. Resource-scope ancestry is cached and each
  resource delta is enumerated once, eliminating repeated per-ancestor temporary arrays while
  preserving atomic checks. The intermediate history rate improved from 61.5 to approximately
  71.4 verifications/s, but remains materially below the original unbounded path.
- GC now marks outcome evidence and has more speculative COW pages to delete. Per-invocation
  throughput is consequently not a normalized per-object deletion comparison. Raw scanned,
  candidate/deleted counts and storage amplification are retained in the artifact. It is not a
  benchmark of shared GC, which remains disabled.
- Memory/standalone-tree changes of a few percent occur in short, sampled runs and do not
  establish a production regression or gain. Transaction reads also parse a larger control head.
  Larger workloads and independent repetitions are required before capacity commitments.

Representative suites used `BENCH_SIZE=100`, `BENCH_REPEATS=3`, `BENCH_ITERATIONS=100` and
`BENCH_SIZES=256`, sequentially on the same host. Validation, indexed document paths, all 26
mutation modes, 140 join cases and optimistic independent/contended concurrency completed with
exit code zero. Mutation rows report zero failures. One-to-many warm native join p50 with batch
64 was 39.03 → 38.88 ms without selection, and 4.02 → 5.27 ms with selection; the latter is a
material noisy-tail/small-selection regression requiring further workload qualification. Independent
optimistic throughput was 471.4 → 372.3 commits/s (200 commits, zero conflicts); contended was
215.9 → 181.6 (50 commits, 150 expected conflicts). These small runs do not establish tail SLAs.

Independent S3 clients were also exercised with the existing deterministic fake-transport
performance suite; each case preserves exact callback/commit/balance assertions. Actual recorded
request counts per committed transaction were:

| Simulated shared-S3 case           | Baseline requests/commit | Current requests/commit |
| ---------------------------------- | -----------------------: | ----------------------: |
| contended FakeS3 optimistic        |                    43.40 |                   51.70 |
| contended FakeS3 pessimistic_write |                    25.65 |                   28.20 |
| dynamic transfers FakeS3           |                    32.75 |                   34.90 |
| 256-row batch and cleanup FakeS3   |                   692.00 |                  694.00 |

Those existing tests include setup requests where counters are not reset; their elapsed intervals
follow the source test, so the artifact preserves that limitation. Memory pessimistic stress also
ran with four independent database instances and 50 rounds in each independent/contended mode,
with 200 successful commits and no lost updates. No live AWS latency, request pricing, hardware
allocation ceiling or power-loss result is claimed. S3 format 2 adds 80 envelope bytes per body
and a protected-header metadata field; payload-byte metrics do not represent HTTP wire bytes.

Reproduce the custom comparison after separately building both checkouts:

```bash
BENCH_ROOT=/path/to/baseline BENCH_SECURITY_SIZE=300 node --expose-gc benchmarks/security-hardening.mjs
BENCH_ROOT=. BENCH_SECURITY_SIZE=300 node --expose-gc benchmarks/security-hardening.mjs
BENCH_SIZE=100 BENCH_REPEATS=3 BENCH_ITERATIONS=100 BENCH_SIZES=256 node benchmarks/run.mjs validation paths mutations joins concurrency
node scripts/stress/concurrency-baseline.mjs 50 4 pessimistic_write
pnpm exec vitest run --project @duraxis/storage-s3 src/__test__/pessimistic-performance.spec.ts --maxWorkers 1 --disableConsoleIntercept --silent=false
```

The task remains incomplete. Internal acceptance gaps are the integrated distributed pinning,
preparation/fencing/reclamation protocol, complete persistence/resource fault matrices and broader
property qualification. External qualification gaps are Windows/macOS job execution, dedicated
live AWS testing, actual power-loss validation and administrator verification of remote release
controls. These blockers apply irrespective of passing local checks; **do not release 1.0.0 on
this report's authority**.

## Contract references

The persistence ordering was checked against the [Linux fsync contract](https://man7.org/linux/man-pages/man2/fsync.2.html).
S3 publication follows [AWS conditional-write semantics](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html)
and uses opaque ETags. These references describe platform contracts; they do not replace the
missing deployment-specific power-loss or live provider experiments.

macOS flush fallback details were checked in the [bundled libuv source](https://github.com/nodejs/node/blob/v24.15.0/deps/uv/src/unix/fs.c).
