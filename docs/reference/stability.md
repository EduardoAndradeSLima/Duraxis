<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Stability and General Availability

**Duraxis — The stable embedded database framework for TypeScript and Node.js.**

Duraxis 1.0.0 is the first stable, generally available release. All nine public packages belong to the stable framework ecosystem. The [published V1 commit](https://github.com/Joaopdiasventura/Duraxis/commit/9b44e18bc54a190914ff7667cc400ca7a8ce3606) and [successful release run](https://github.com/Joaopdiasventura/Duraxis/actions/runs/47587082410) identify the released baseline.

Stable means supported public contracts are released, maintained, versioned and governed by compatibility policies. It does not mean every infrastructure configuration is certified or every possible failure is eliminated. The maintainer's post-release product decision establishes that real AWS infrastructure qualification is not a mandatory prerequisite for stable classification or ordinary publication. This decision supersedes the initial V1 assessment criteria; it does not claim execution of any additional infrastructure tests.

## Stable capabilities

| Area                    | Stable public scope                                                                                                                     |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Engine and queries      | Core database engine, native Query Builder and execution, B+Tree indexes, supported joins/aggregates, streaming and resource governance |
| Application integration | Type-safe ORM, transaction propagation, schema migrations, NestJS integration and CLI                                                   |
| Transactions            | Optimistic transactions and the documented supported pessimistic operations; atomic conditional publication and outcome reconciliation  |
| Storage                 | Storage contracts; Memory, Disk and Amazon S3 backends; documented persistence and recovery mechanisms                                  |
| Persistence             | Distinct stable V1 format families and explicit compatibility/rejection rules                                                           |

The nine stable packages are `@duraxis/core`, `@duraxis/orm`, `@duraxis/nestjs`, `@duraxis/cli`, `@duraxis/migrations`, `@duraxis/storage`, `@duraxis/storage-memory`, `@duraxis/storage-disk` and `@duraxis/storage-s3`. Their first stable versions are 1.0.0; subsequent versions remain independent. The workspace root and `@duraxis/storage-testkit` are private development packages, not public releases.

## Amazon S3 Storage — Stable

Shared ownership is the default and supports ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Configure `ownership: "exclusive"` explicitly for **one owning runtime per namespace**, with concurrent application requests and transactions within that runtime. Conditional object operations, protected namespace ownership and documented recovery procedures are part of this contract. Configure [IAM and namespace permissions](../storage/amazon-s3.md) and follow [offline recovery](../operations/s3-offline-recovery.md) after interrupted exclusive ownership. Claims do not authorize automatic takeover, and destructive S3 garbage collection is unsupported.

`ownership: "shared"` supports reopening the same shared namespace after abrupt termination without
requiring process ownership release. This restart behavior does not promote concurrent shared
writers to stable status. Transaction locks, existing lease recovery and fencing remain enforced;
an interrupted pessimistic transaction can still require transaction recovery. There is no
production-grade serverless or unrestricted distributed-concurrency qualification.

Administrative offline S3 recovery supports verified stable V1 namespaces at their original bucket
and prefix. It conditionally releases only the inspected claim after explicit offline isolation and
quiescence confirmation and read-only integrity/outcome checks. It adds no leases, renewals,
automatic takeover or technical fencing. Failed verification retains the reconstruction fallback;
unknown recovery outcomes require renewed inspection. Normal acquisition still rejects an active owner.

Memory is stable volatile process-local storage. Disk is stable local persistence with exclusive directory ownership, synchronization and journal recovery. Deployment owners remain responsible for authorization, capacity, backup/restoration and filesystem/device or service configuration. Infrastructure-specific integration suites provide additional assurance for relevant changes and deployments; they are not a universal stability or publication prerequisite. Simulators and logical I/O measurements must retain their evidence classifications.

## Experimental capabilities

APSE fixed/manual built-in compositions are stable and opt-in; CPSE remains the default. Stable combinations include the built-in JSON, Segmented and Binary codecs with supported APSE record/index policies on official Memory, Disk and S3 drivers. This is a functional support statement and makes no performance superiority claim. Opt-in automatic APSE maintenance remains experimental. Custom codecs and custom drivers remain experimental unless separately qualified. Maturity belongs to an exact engine, codec, driver and policy composition; see the generated [physical composition matrix](compatibility.md#supported-physical-composition-maturity) and inspect an effective runtime choice with `DuraxisDatabase.explainConfiguration()`. The current source also supports independent codec selection and custom codecs through the `@duraxis/core/codecs` extension contracts. Verify the generated API reference and release notes for the installed Core version because branch capabilities may not be present in every published release. Existing data is not converted when selection changes; supported compositions are checked by persisted identity.

Concurrent shared S3 writers remain experimental and use the same stable V1 representation. Shared ownership itself is the default and supports ordinary hot reload and reopening after abrupt termination. Experimental concurrent-writer contracts can change; isolate their use and review the documented restrictions before upgrades. See [experimental shared concurrency](../transactions/distributed-concurrency.md).

## Unsupported and future scope

Distributed garbage collection is not supported; distributed snapshot/preparation protection and safe reclamation remain future engineering work. Distributed high availability, automatic failover, replication, multi-region coordination and horizontal engine scaling are outside the supported stable scope. There are no delivery-date commitments. Unsupported capabilities do not block maintenance releases of supported functionality, and planned work does not authorize unsupported operations.

## Compatibility guarantees and boundaries

- Supported public APIs follow Semantic Versioning. Compatible fixes and additions preserve existing supported use; breaking public contracts require a major version and documented migration guidance. The explicitly exported codec extension contracts under `@duraxis/core/codecs` are public; internal engine and transaction contracts are not. Check the generated API reference for the installed package version before using branch-only capabilities.
- [Stable persistence families](../architecture/physical-formats.md) start at V1 with distinct identities. Incompatible representations require explicit format version changes and deliberate migration procedures. Package versions and format versions are independent. Beta 0.x storage has no stable compatibility guarantee; initialize fresh stable storage rather than assuming conversion or downgrade support.
- [Transaction guarantees](../transactions/isolation.md) depend on documented operation and mode. There is no universal serializable-isolation or hardware power-loss guarantee. External side effects remain outside database transactions; reconcile unknown commit outcomes before retrying non-idempotent work.
- [Storage contracts](../architecture/storage-contract.md) preserve conditional/version semantics, ownership, bounded operations and corruption handling. Driver-specific durability and recovery boundaries remain applicable.
- [Migrations](../migrations/README.md) retain artifact identity, transactional history and documented upgrade/downgrade restrictions. Coordinate incompatible writers and rehearse supported recovery; installing an older package does not establish database downgrade compatibility.
- Runtime and peer requirements are declared in package manifests and summarized in [compatibility](compatibility.md). Repository development uses `.node-version` and the root `packageManager`; new baseline requirements receive explicit compatibility review.
- Security fixes use the [security policy](../../SECURITY.md) and [ongoing release policy](../contributing/release-policy.md). Stable classification is not a promise of zero vulnerabilities, a fixed support SLA, LTS windows or unlimited backports.

## Historical evidence

Initial-release assessments are retired. Their original contents and dated execution results remain accessible through the [engineering archive](../engineering-reports/README.md), separately from current product status and release policy. Historical findings and benchmarks retain their original meaning; the current GA decision does not rewrite those records.
