<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Document security, resources and schema consistency review

This report records the original security implementation and its measurements. See the [primary-key and performance follow-up](write-path-review-2026-12-01.md) for the subsequent identity-validation fix, profiling and updated comparisons against `a016c22`.

The starting implementation was commit `dac2bda`. The repository, including its existing JSON-column validation and distributed commit protocol, was reviewed before changes. Standard JSON, the B+Tree, WAL, conditional control-head publication and existing resource scopes are retained. No dependency, native extension or storage format was added.

## Findings and fixes

| Verified issue                                                          | Root cause                                                                                                                                                                                                                        | Change                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Additional fields had weaker validation than declared JSON columns.     | `validateDocument()` copied additional values into a record and relied on native JSON serialization. Unsupported values could disappear, change type or execute hooks.                                                            | Core applies the same structural rules to declared JSON and additional values before cloning or serialization.                                                                                                                                                                                                                           |
| Reflection and cloning could execute untrusted behavior.                | Some root-object checks, schema-list iteration, pessimistic wrappers and batch mapping inspected or cloned values before rejecting proxies and accessors. The estimator used observable property operations on unchecked objects. | Native proxy detection precedes reflection; prototype chains and data descriptors are checked; ordinary dates use intrinsic methods. Pessimistic and ORM entry points share Core capture.                                                                                                                                                |
| Writes retained external nested references across asynchronous work.    | Generation, record reads, lock acquisition and queuing could occur before a detached copy existed.                                                                                                                                | Direct writes and homogeneous changes capture input synchronously before asynchronous work, including Date identities used for administrative transformations. Streaming operations capture entries as they are consumed.                                                                                                                |
| Batch wrappers could execute behavior before document validation.       | Array element getters, iterator-method getters and thenable entries could execute during iteration or materialization.                                                                                                            | Core and ORM share descriptor-based batch iteration. Dense native arrays are read through descriptors; proxies, accessors and unsafe entries are rejected before yielding. Normal iterators and AsyncIterables remain streamed.                                                                                                          |
| Database policies were replaced by implicit validation defaults.        | JSON validation called the estimator with its fixed defaults; field errors could erase resource classification.                                                                                                                   | Effective limits are threaded through column/document validation, generation, encoding, transformations, referential updates, query overlays/operators and mutation target accounting. Document depth is separate from wrapper and predicate nesting. Resource failures retain their type, including the cause of a chunked ORM failure. |
| Allocation accounting missed important stages.                          | Input/default clones, previous-record decoding, schema normalization and migration validation could precede appropriate reservations.                                                                                             | Existing scope reservations cover capture, parsing, generation, aggregate collection-definition normalization and per-row migration validation. Queue captures release before the next queued operation begins. Failures, cancellation and rollback release or close reservations.                                                       |
| Invalid defaults could become published schema metadata.                | Validation did not consistently apply database depth and aggregate document-size policies to defaults and all alteration routes.                                                                                                  | Creation, alteration and index-only changes check effective policies before publication. Default depth includes its position below the document root; aggregate serialized size excludes the primary key.                                                                                                                                |
| Immutable metadata was repeatedly processed during document operations. | Document validation revalidated collection definitions and generation rules, including large defaults.                                                                                                                            | Normalized metadata is detached, frozen and reused. Default estimates and schema signatures are cached on immutable decoded schema objects. Each generated document still receives an independent default copy.                                                                                                                          |
| Safe schema-only advancement was unnecessarily rejected.                | Every staged schema change and every catalog difference caused rebase rejection.                                                                                                                                                  | Schema-only transactions without record-dependent decisions can rebase and stream validation over the latest committed view. A data writer can survive an unrelated schema change when its own observed schemas and dependencies are unchanged.                                                                                          |

The starting commit already contained streaming commit-time schema validation, catalog conflict checks and conditional publication. A successful migration race bypass was not established in that implementation. Those protections were verified and retained; the changes make safe advancement explicit and keep record-dependent transformations on their original snapshot.

`packages/migrations/src/diff.ts` already classified the reviewed constraint tightening cases appropriately. Its behavior was preserved and exercised by migration regressions. Migration schema canonicalization was hardened before property access and made iterative.

## Validation and ownership

Accepted JSON contains finite numbers, strings, booleans, null, dense arrays and plain objects with enumerable string data properties. Rejected inputs include unsafe names, accessors, proxies and proxy prototypes, serialization hooks, cycles, sparse arrays, hidden/symbol properties, unsupported prototypes, functions, symbols, bigint, undefined JSON children and nonfinite numbers. Rejection instrumentation verifies that getters, proxy traps and serialization hooks do not execute.

Declared undefined values retain the omitted-column convention; additional undefined values are rejected. Nullable columns, absent columns and JSON null remain distinct. Declared scalar constraints, Unicode length semantics, date normalization, generated values, immutable columns and independent defaults are preserved. Negative zero is normalized during cloning, preserving the old JSON round-trip semantics in returned and stored values.

Public document-write entry points check and detach input. Internal owned-value generation, normalization and encoding avoid copying those detached values repeatedly. These internal entry points are not exposed through the package's public index. Final schema/field validation and actual byte enforcement remain in Core. The ORM does not implement another JSON validator.

Traversal, cloning, document encoding and canonical schema encoding use iterative processing. Document encoding enforces the cumulative UTF-8 limit while emitting JSON tokens. Shallow control metadata may use native JSON encoding only after a bounded iterative preflight excludes proxies, hooks, accessors and unsupported values and proves a safe depth. The preflight thresholds choose an encoder; they do not reject otherwise valid deeper metadata, which uses the iterative fallback. Reopening a database with a 6,000-level default is covered.

## Transactional argument and deterministic tests

1. Commit preparation scans the target collection against the transaction's committed snapshot plus staged transformations. Validation is streamed and its temporary memory is reserved per row.
2. Record-dependent schema work cannot advance to a different data generation. It conflicts instead of replaying decisions or transformations.
3. An eligible schema-only transaction can advance only when its catalog and observed metadata dependencies still match. Its target schema is then validated over the newer committed records.
4. Writers against a changed relevant schema conflict. Full-catalog observations and foreign-key dependencies retain conservative catalog checks.
5. A failed control-head CAS returns through snapshot validation. A prepared candidate is reused only for the same data generation. A newer generation causes preparation and schema validation to run again.
6. Schema, transformed records and migration metadata share the same atomic publication. Validation failure publishes none of them.

Deterministic capture tests cover mutation of nested references and administrative Date identities. Depth tests include exact-limit batches, deeper predicate wrappers, overlays and migration scans. Barrier-controlled tests cover concurrent invalid inserts and updates, valid concurrent writes, stale writers, competing alterations, record-dependent migrations, unrelated collection schema publication and rollback/reopening with integrity checks. Independent S3 clients have deterministic publication-CAS tests for both a losing writer and a losing migration. Memory and actual Disk tests cover rollback and reopening; S3 uses both fake conditional transport and SDK HTTP scenarios. The shared live S3 scenario remains opt-in.

No new global or collection lock was introduced. Existing pessimistic ownership maintenance restrictions and conservative predicate/foreign-key conflicts remain in force.

## Compatibility and limits

- Values previously coerced by native JSON serialization now fail. Applications must explicitly convert additional Date values, unsupported objects and nonfinite/undefined values before submission. Unsafe column names are rejected as well; a legacy catalog using such names needs migration with an earlier compatible version before upgrade.
- Streaming producers must keep entries stable until consumption. Validated/captured entries are detached before later asynchronous work. Iterator methods, sequence providers and clock callbacks execute by their explicit API contracts; they are application code, not a sandboxed execution environment. Accessor iterator methods, custom array iterators and thenable batch entries are rejected.
- Working bytes estimate allocations; they are not an exact V8 heap cap. Engine property enumeration allocates key lists, GC is asynchronous, and synchronous capture consumes CPU proportional to the admitted value. Very large configured budgets can therefore permit noticeable event-loop work. Serialized document bytes are checked exactly.
- Metadata reuse is attached to immutable decoded objects. A storage-head refresh still parses and verifies its JSON and checksums; this change does not introduce an unbounded global schema cache or skip integrity verification.
- There is no automatic full legacy-data scan on database open. Schema changes validate affected records, and rewrites must satisfy the new admission rules. Mixed-version writers and direct physical storage mutations are outside the verified cooperating-writer model.
- Live AWS behavior was not executed here without its existing explicit opt-in. POSIX process suspension and graceful signal-delivery scenarios are skipped on Windows. AbortSignal cancellation, resource cleanup and the remaining independent-process SDK scenarios were exercised.
- Benchmarks are local measurements. The small write comparison is not a production capacity or AWS latency claim. Performance regressions and higher sampled allocation peaks are reported rather than hidden behind an aggregate average.

See [document admission](../orm/document-validation-specification.md) for the operational contract, [distributed concurrency](../transactions/distributed-specification.md) for ownership details, and the original Changeset (consumed during release) for release scope.

## Verification results

Executed on Windows with Node v24.21.0:

| Check                                                                         | Result                                                                   |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `pnpm build`                                                                  | All package builds passed.                                               |
| `pnpm exec vitest run --maxWorkers 1 --testTimeout 30000 --hookTimeout 30000` | 699 passed, 46 skipped; 63 files passed and one skipped; 430.82 seconds. |
| `pnpm typecheck:only`                                                         | All package type checks passed.                                          |
| `pnpm validate:manifests` and `pnpm validate:artifacts`                       | Passed.                                                                  |
| Prettier check with repository ignore files                                   | Passed; no separate lint script is defined.                              |
| `git diff --check`                                                            | Passed.                                                                  |
| `pnpm exec changeset status`                                                  | Passed.                                                                  |

The 46 skips comprise 44 opt-in live S3 tests and two Windows-incompatible process-signal cases. SDK HTTP/fake transport S3 tests did run. CLI fixture paths were normalized for Windows short-path module identity, and generated-project tests received a larger compilation timeout; assertions were retained.

## Baseline comparison

Baseline: original built Core and ORM at `dac2bda`, with unchanged storage packages. Mutation runs used Memory storage, 100 records and two repetitions, sequentially with test/build processes stopped. The existing `delete-1000-ids` label caps its actual IDs at `BENCH_SIZE`, so this run used 100. All 26 workload/mode rows completed with zero failures. Storage counters and document examination counts matched in every paired row.

Validation ran 1,000 warmup iterations, then seven samples of 500 iterations per case, with explicit GC between samples. Values below are the median of sample mean milliseconds per document, not individual-operation latency percentiles. Encoded output sizes matched: 44, 33,201 and 33,202 bytes.

| Validation and encoding | Baseline ms | Current ms |  Change |
| ----------------------- | ----------: | ---------: | ------: |
| small-scalars           |      0.0169 |     0.0376 | +122.0% |
| declared-json-32k       |      0.2892 |     0.9434 | +226.2% |
| additional-json-32k     |      0.2344 |     0.3097 |  +32.1% |

| Native mutation        | Baseline records/s | Current records/s |  Change |
| ---------------------- | -----------------: | ----------------: | ------: |
| single-primary-update  |                3.7 |               7.6 | +104.8% |
| single-unique-delete   |                5.1 |               8.1 |  +58.2% |
| update-100-ids         |              132.9 |              80.5 |  -39.4% |
| delete-1000-ids        |              181.5 |             151.5 |  -16.6% |
| secondary-update       |              138.3 |             207.8 |  +50.3% |
| composite-delete       |              640.1 |             573.5 |  -10.4% |
| heterogeneous-update   |              287.8 |             129.2 |  -55.1% |
| async-stream-update    |              614.4 |             524.3 |  -14.7% |
| concurrent-optimistic  |               53.2 |              52.0 |   -2.2% |
| concurrent-pessimistic |               26.4 |              19.7 |  -25.2% |

The full [machine-readable artifact](../../benchmarks/results/document-security.json) includes all 26 mutation modes, latency samples, storage counts and sampled memory. Maximum sampled heap across those rows was 111.5 MiB for baseline and 246.0 MiB for current. These samples include GC timing and are neither retained-heap measurements nor proof of a leak.

The stronger ownership and structural checks have measurable CPU and allocation costs. Several write workloads regress substantially. Two repetitions provide no statistical confidence for individual gains or losses, and these measurements do not establish production capacity, long-run memory behavior or AWS latency. Performance remains a deployment risk requiring workload-specific capacity testing.

Reproduce after building the baseline checkout and current checkout, using separate sequential runs:

```powershell
$env:BENCH_SIZE = '100'
$env:BENCH_REPEATS = '2'
# Run in the baseline checkout, then in the current checkout:
node benchmarks/mutations.mjs
# In the current checkout, pointing at the built baseline Core:
$env:BASELINE_CORE_PATH = '.cache/security-baseline/packages/core/dist/index.js'
$env:BENCH_ITERATIONS = '500'
$env:BENCH_REPEATS = '7'
node --expose-gc benchmarks/document-validation.mjs
```

## Modified files

- Original `.changeset/safe-document-admission.md` (consumed during release)
- [benchmarks/document-validation.mjs](../../benchmarks/document-validation.mjs)
- [benchmarks/results/document-security.json](../../benchmarks/results/document-security.json)
- [docs/distributed-concurrency.md](../transactions/distributed-specification.md)
- [docs/document-validation.md](../orm/document-validation-specification.md)
- [docs/security-review-2026-12-01.md](security-review-2026-12-01.md)
- [packages/cli/src/**test**/cli.spec.ts](../../packages/cli/src/__test__/commands/cli.spec.ts)
- [packages/cli/src/**test**/setup.spec.ts](../../packages/cli/src/__test__/setup/setup.spec.ts)
- [packages/core/src/**test**/configuration.spec.ts](../../packages/core/src/__test__/schema/configuration.spec.ts)
- [packages/core/src/**test**/document-safety.spec.ts](../../packages/core/src/__test__/resources/document-safety.spec.ts)
- [packages/core/src/**test**/document-writes.spec.ts](../../packages/core/src/__test__/resources/document-writes.spec.ts)
- [packages/core/src/**test**/json-constraints.spec.ts](../../packages/core/src/__test__/schema/json-constraints.spec.ts)
- [packages/core/src/**test**/schema-concurrency.spec.ts](../../packages/core/src/__test__/schema/schema-concurrency.spec.ts)
- [packages/core/src/catalog/collection-schema-model.ts](../../packages/core/src/catalog/collection-schema-model.ts)
- [packages/core/src/commit/commit-coordinator.ts](../../packages/core/src/commit/commit-coordinator.ts)
- [packages/core/src/physical/codecs/json/metadata/manifest-format.ts](../../packages/core/src/physical/codecs/json/metadata/manifest-format.ts)
- [packages/core/src/database/duraxis-database.ts](../../packages/core/src/database/duraxis-database.ts)
- [packages/core/src/generation/generated-value.ts](../../packages/core/src/generation/generated-value.ts)
- [packages/core/src/generation/primary-key.ts](../../packages/core/src/generation/primary-key.ts)
- [packages/core/src/index.ts](../../packages/core/src/index.ts)
- [packages/core/src/mutations/mutation-batch.ts](../../packages/core/src/mutations/mutation-batch.ts)
- [packages/core/src/mutations/mutation-executor.ts](../../packages/core/src/mutations/mutation-executor.ts)
- [packages/core/src/query/context/query-context.ts](../../packages/core/src/query/context/query-context.ts)
- [packages/core/src/query/executor/operators/operators.ts](../../packages/core/src/query/executor/operators/operators.ts)
- [packages/core/src/relations/foreign-key-manager.ts](../../packages/core/src/relations/foreign-key-manager.ts)
- [packages/core/src/resources/json-serialization.ts](../../packages/core/src/resources/json-serialization.ts)
- [packages/core/src/resources/resource-manager.ts](../../packages/core/src/resources/resource-manager.ts)
- [packages/core/src/transactions/transaction.ts](../../packages/core/src/transactions/transaction.ts)
- [packages/migrations/src/**test**/json-constraints.spec.ts](../../packages/migrations/src/__test__/json-constraints.spec.ts)
- [packages/migrations/src/schema.ts](../../packages/migrations/src/schema.ts)
- [packages/orm/src/**test**/discovery.spec.ts](../../packages/orm/src/__test__/discovery.spec.ts)
- [packages/orm/src/**test**/json-constraints.spec.ts](../../packages/orm/src/__test__/json-constraints.spec.ts)
- [packages/orm/src/decorators/column.decorator.ts](../../packages/orm/src/decorators/column.decorator.ts)
- [packages/orm/src/decorators/primary-column.decorator.ts](../../packages/orm/src/decorators/primary-column.decorator.ts)
- [packages/orm/src/mapping/entity-hydrator.ts](../../packages/orm/src/mapping/entity-hydrator.ts)
- [packages/orm/src/mapping/entity-mapper.ts](../../packages/orm/src/mapping/entity-mapper.ts)
- [packages/orm/src/mapping/value-transformer.ts](../../packages/orm/src/mapping/value-transformer.ts)
- [packages/orm/src/metadata/metadata-validator.ts](../../packages/orm/src/metadata/metadata-validator.ts)
- [packages/orm/src/repository/repository.ts](../../packages/orm/src/repository/repository.ts)
- [packages/orm/src/schema/schema-exporter.ts](../../packages/orm/src/schema/schema-exporter.ts)
- [packages/storage-disk/src/**test**/pessimistic.spec.ts](../../packages/storage-disk/src/__test__/pessimistic.spec.ts)
- [packages/storage-s3/src/**test**/database-scenarios.ts](../../packages/storage-s3/src/__test__/conformance/database-scenarios.ts)
- [packages/storage-s3/src/**test**/pessimistic-process.spec.ts](../../packages/storage-s3/src/__test__/ownership/process/pessimistic-process.spec.ts)
- [packages/storage-s3/src/**test**/pessimistic.spec.ts](../../packages/storage-s3/src/__test__/driver/pessimistic.spec.ts)
- [packages/storage-s3/src/**test**/s3-concurrency.spec.ts](../../packages/storage-s3/src/__test__/ownership/concurrency/s3-concurrency.spec.ts)
