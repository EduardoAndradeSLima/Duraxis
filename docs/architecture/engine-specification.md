<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Engine and storage architecture

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

This detailed engine specification explains the implementation behind transactional application APIs. Start with the [architecture topics](README.md) for source-linked guides, and use the [compatibility record](../reference/compatibility.md) for centralized version and format conditions.

## Storage contract and publication

A driver supplies versioned object reads, conditional puts and deletes, and prefix listing. Core requires the `boundedReads` capability. Optional iteration, ownership verification, closing, and metrics are described in [the interface](../../packages/storage/src/contracts/storage-driver.interface.ts). Conditional versions must represent the actual object's current version; drivers and all cooperating writers must obey the same conditional semantics. Checksums detect corruption but do not authenticate a writer.

```mermaid
sequenceDiagram
  participant T as Transaction
  participant S as Storage
  T->>S: Read control head and snapshot roots
  T->>T: Stage changes and validate dependencies
  T->>S: Write immutable documents, tree nodes and commit record
  T->>S: Conditional put of control head
  alt CAS succeeds
    S-->>T: Published atomically
  else CAS rejected
    T->>T: Validate against latest generation and retry if compatible
  else response lost
    T-->>T: Outcome unknown - reconcile before retrying business action
  end
```

The head is the atomic publication point. A failed attempt may leave unreferenced immutable objects. Known contention permits bounded preparation retries without rerunning the callback. Changes can rebase only after dependency validation; conflicts are surfaced. A lost publication response can mean the commit succeeded: use commit-status/outcome APIs and application-level idempotency rather than assuming rollback. Commit status remains unknown when sufficient evidence is unavailable. The durable outcome index is preserved across checkpoints and logical ownership cleanup; missing or expired transient evidence is never proof of rollback. See [distributed concurrency](../transactions/distributed-specification.md) for ownership, fencing, predicate dependencies, clock assumptions and reconciliation.

## Indexes, queries and transactions

Documents and primary/secondary index roots are committed together. The B+ tree stores immutable nodes; mutations produce replacement paths, including split/merge handling, and validation checks structural invariants. Secondary indexes are maintained with document changes and can be checked by the integrity tools. The rule-based query planner selects available access paths; the compiler and executor apply predicates, sorting, projection, pagination and budgets. See the Core package for the supported query API and [document validation](../orm/document-validation-specification.md) for JSON and schema constraints.

Transactions read a captured snapshot and see their own staged writes. Optimistic transactions are the default; conflict checks cover observed dependencies and writes, with conservative conflicts for predicates. Do not assume unrestricted serializability, range locks, or that an arbitrary external side effect is rolled back. Pessimistic record ownership uses leases and fencing, not general predicate locks. Schema changes and foreign-key effects are validated during commit. The ORM maps decorated entities and relations onto Core; NestJS supplies injected repositories and transaction context. Their setup and lifetime rules are in their package READMEs.

### Copy-on-write B+ tree

```mermaid
flowchart LR
  Old[Old root] --> OldBranch[Old branch]
  OldBranch --> Shared[Unchanged leaf]
  OldBranch --> OldLeaf[Old leaf]
  New[New root] --> NewBranch[New branch]
  NewBranch --> Shared
  NewBranch --> NewLeaf[Replacement leaf]
```

An update writes replacement nodes on the changed path; the old root remains readable by snapshots. Splits and merges can replace additional nodes. Index verification checks the resulting structure and document/index consistency.

### Query execution

```mermaid
flowchart LR
  Query[Logical query] --> Validate[Validate]
  Validate --> Plan[Rule-based planner]
  Plan -->|select access path| Compile[Compile physical plan]
  Compile --> Drive[Driving access and root predicates]
  Drive --> Join[Native batched index join stages]
  Join --> Execute[Residual filter and optional root aggregation]
  Execute --> Order[Ordering and cursor pagination]
  Order --> Result[Projection and results]
```

The selected driving path depends on the predicate and available indexes; sorting, pagination and resource budgets apply where required. Join targets require a usable primary or secondary index prefix. All join stages share a captured snapshot, transaction overlay and query page cache. ORM relation loading compiles to these Core operators. See [native joins](../queries/join-specification.md) for cardinality, hydration, locking and memory semantics.

### ORM and NestJS transactions

```mermaid
sequenceDiagram
  participant Service as Nest provider
  participant Context as Transaction context
  participant ORM as ORM repository
  participant Core as Core transaction
  Service->>Context: Invoke transactional method
  Context->>Core: Start or join by propagation
  Service->>ORM: Read or mutate
  ORM->>Core: Use transaction-scoped operations
  Context->>Core: Commit or roll back
```

Transactions cover Duraxis operations, not external side effects. Propagation and provider lifecycle restrictions are described in the NestJS package guide.

## Recovery and maintenance

Authoritative publication goes through one control-head CAS helper shared by the commit
coordinator, ownership manager and history checkpoint path. A copy-on-write `outcomeRoot` joins
the existing data/ownership roots in that CAS, retaining transaction evidence independently of
the compactable commit chain. Terminal ownership receipts are transferred into the outcome
index atomically with their removal. Evidence is retained indefinitely; missing evidence remains
unknown. Optimistic read-only transactions do not publish an identity.

Recovery and verification use hierarchical traversal budgets for references, working memory,
reads/bytes, duration, errors and cancellation. History can be verified in bounded pages.
Index consistency streams membership checks and cardinality instead of materializing complete
expected/actual maps. See [the hardening report](../engineering-reports/security-hardening-1.0.0.md) for exact guarantees,
measured overhead and incomplete distributed lifecycle work.

Core commit records link published generations and support history verification and commit-status lookup. This is distinct from the disk driver's physical checksummed journal (write-ahead log), which recovers local storage operations on open. Recovery cannot prove a timed-out remote write failed. Checkpoints and reachability-based garbage collection require appropriate exclusive ownership; destructive shared-storage GC is unsupported because remote snapshot reachability is not established. See [production hardening](../operations/production-hardening.md).

### Snapshot reachability and garbage collection

```mermaid
flowchart TD
  Head[Published head] --> Roots[Manifest and index roots]
  Snapshot[Protected local snapshots] --> Roots
  Roots --> Reachable[Reachable immutable objects]
  Scan[Reachability scan] --> Reachable
  Scan --> Candidates[Unreachable candidates]
  Candidates --> Delete[Delete when supported and safe]
```

The diagram is a logical view; snapshots can have different roots. Shared-storage destructive GC is disabled because remote snapshots cannot yet be proven reachable. Ownership cleanup is separate from object deletion.

### Migration lifecycle

```mermaid
flowchart LR
  Model[Entity schema or manual migration] --> Generate[Create migration and snapshot]
  Generate --> Review[Review and commit]
  Review --> Apply[Apply before startup]
  Apply --> Check[Check history and schema]
  Check --> Start[Start application]
```

Migrations and their history are transactional, but deployment coordination and stopping incompatible writers remain operational responsibilities. See the migrations and CLI package guides.

## Driver boundaries

| Driver | Consistency and durability boundary                                     | Failure and trust limitations                                                                                                                                                                                                                                              |
| ------ | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Memory | Conditional operations on one driver instance; volatile.                | Process loss loses all data; independent instances do not share state. No persistence or cross-process coordination.                                                                                                                                                       |
| Disk   | Exclusive directory owner; immutable payloads and checksummed journal.  | No multi-host coordination. Filesystem and directory-sync support affect crash durability; consult `durability`. Manual recovery requires verifying exclusive access; supported Linux dead-process recovery is opt-in.                                                     |
| S3     | Conditional object writes publish shared state for cooperating clients. | Requires actual provider conditional semantics and appropriate read/write permissions. Network timeouts can leave unknown outcomes. Arbitrary object writers are trusted; compatible endpoints are not automatically equivalent to AWS. Shared destructive GC is disabled. |

Durability of a committed transaction depends on successful publication and the underlying driver's persistence guarantees. No driver provides authorization for an untrusted client with arbitrary access to its underlying objects.
