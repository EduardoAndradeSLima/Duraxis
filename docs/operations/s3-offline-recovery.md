<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# S3 offline recovery and namespace reconstruction

Use this procedure after an interrupted exclusive owner or an ambiguous mutation leaves a non-expiring
claim, or for a coherent backup of a database already using stable V1. There is no automatic
in-place takeover. Administrative offline recovery can release a verified stable V1 namespace
without changing its prefix. Never delete, expire, manually edit or restore a `runtime` claim to force another owner.
The [stability contract](../reference/stability.md) defines the supported operating model.

For ordinary hot reload, default shared ownership admits compatible runtimes through a persistent
shared marker and requires no administrative recovery after process termination. This command
does not release shared markers or recover abandoned transaction locks. To transition an existing
exclusive namespace, stop its runtime and gracefully release ownership, or complete this offline
procedure first; shared admission then conditionally replaces the released record. Active exclusive
claims cannot be bypassed, and shared markers cannot be converted back to exclusive ownership.

## Diagnose and recover in place

An `OWNERSHIP_CONFLICT` means the exclusive record is active, shared, incompatible or changed
concurrently. A process crash, forced watch restart, failed bootstrap without cleanup, or lost
write acknowledgement can leave a non-expiring claim. State and age do **not** prove abandonment.
Status reads the existing claim; it never acquires ownership or initializes Core, ORM or migrations.

```bash
# Central configuration, environment overrides and named connection selection apply.
duraxis ownership:status --database primary --json
duraxis ownership:recover --database primary --dry-run --json
# Copy the exact ETag, including its embedded quotes, from status.
duraxis ownership:recover --database primary --expected-version '<etag>' --confirm-offline --yes --json
```

These commands evaluate trusted configuration and construct the configured S3 driver. Standard S3
construction does no remote I/O; application-specific factory side effects remain the operator's
responsibility. Memory, Disk and unsupported drivers cannot use this protocol. The CLI has no
mandatory S3 dependency. Dry-run accepts an optional expected version but rejects mutation
confirmation flags. Status and dry-run send no mutations.

The CLI requires a directly inspectable factory explicitly configured with `ownership: "exclusive"`, such as `driver: () => new S3StorageDriver({ bucket: "application-data", ownership: "exclusive" })`
imported from `@duraxis/storage-s3`. Unresolved/custom factory shapes fail before invocation because
they could acquire a different driver's ownership. Use an explicit reviewed central configuration
with the original bucket/prefix if the application's factory cannot be inspected.

Before recovery, stop and isolate every runtime, CLI, migration job and background writer;
disable restarts; revoke the former writer's credentials and prevent reacquisition. Establish that
all outstanding storage requests have completed. A local timeout, ETag comparison or operator
confirmation is not technical fencing or proof of remote completion. If quiescence cannot be
established, stop. Preserve a coherent backup of all objects, metadata and provider versions, and
verify restoration independently before granting recovery credentials.

Use dedicated read/list credentials for inspection and validation, plus conditional PutObject
permission on the existing encoded root's `runtime` object for recovery. Keep normal writers
isolated throughout validation and release. Checks cover all database control heads in the S3
namespace, reachable data and indexes, retained history, and durable outcome evidence. Active
transaction ownership, missing outcome evidence, unsupported/corrupt records, changing inventories,
inaccessible objects, or exhausted verification budgets fail closed. Unfinished pessimistic
transactions require separate reconciliation/reconstruction; this command never rewrites
transaction ownership tables. Administrative limits include 100,000 physical objects and a
32 MiB inventory (including estimated entry overhead), four concurrent physical reads, the
driver's aggregate 64 MiB read-buffer budget and a 15-minute verification deadline, in addition
to normal Core traversal limits. Large responses wait for shared buffer capacity. Cancellation
or the first failed read stops further admission and drains admitted reads before close or return.
Both inventory passes reject duplicates; missing objects cannot masquerade as valid tombstones.
These corrective limits are internal, not new normal database configuration options. Full data,
history, index and outcome checks remain mandatory; no sampling is used.

### Measured verification cost

The [benchmark artifact](../../benchmarks/results/offline-ownership-recovery.json) records fresh
Windows Node.js processes, 4 KiB JSON fields, one indexed transaction, and a fake conditional S3
transport with a 1 ms JavaScript timer per GET. It measures complete physical and Core verification,
including the second inventory. It is one sample per case; timer scheduling, GC and other host work
affect the result. It does not qualify cloud latency or production capacity. Run
`node benchmarks/qualification/offline-recovery.mjs` after building to reproduce it.

| Rows | Physical objects | Workers | Elapsed ms | Storage requests | Peak RSS bytes | Maximum in-flight GETs |
| ---- | ---------------- | ------- | ---------- | ---------------- | -------------- | ---------------------- |
| 1000 | 1137             | 1       | 39240.81   | 4902             | 294215680      | 1                      |
| 1000 | 1137             | 4       | 28339.64   | 4902             | 318636032      | 4                      |

The measured concurrent run took less elapsed time and more resident memory for this fixture.
The shared buffer limit bounds admitted payload reservations; sampled process RSS also includes
the runtime, SDK, fake service, Core caches and GC. Sequential Core integrity checks still account
for much of the total cost. The artifact includes the smaller 100-row cases and baseline RSS.

A successful recovery conditionally replaces only the existing ownership record with `released`
and a fresh nonce, using `IfMatch` with the inspected ETag. Data, indexes, metadata, sequences,
history and outcomes stay at their original keys with unchanged bytes. Competing recovery attempts
cannot both succeed with the same version. Start exactly one runtime with the original bucket and
prefix, verify migrations, application reads, indexes and retained transaction IDs, execute a new
transaction, then gracefully close and reopen before accepting traffic.

A lost response, timeout or missing response ETag produces `OUTCOME_UNKNOWN`, even if the remote
record changed. The administrator never blindly retries that mutation. Keep isolation, inspect
again with a new administrator and repeat backup/integrity/outcome verification before deciding
whether a new explicit action is safe. A `released` status is evidence about that record only;
it does not establish storage quiescence or resolve an uncertain business transaction.

CLI failure precedence is `CLEANUP_FAILED`, `OUTCOME_UNKNOWN`, `CANCELLED`, recognized storage
errors, then `COMMAND_FAILED`, identically for JSON and human output. Cleanup failure diagnostics
explicitly retain any unknown mutation outcome. Cancellation stops read-only validation and new
publication admission; an admitted conditional publication finishes within its existing request
deadline. A confirmed successful publication remains successful even if cancellation arrives later.
Administrative close drains admitted work, including rejected operations, and is idempotent.

Always await `database.close({ closeStorage: true })`, `orm.close()` with owned storage, or the
Nest application's close lifecycle. S3 drains admitted operations before conditional release and
retains ownership after an ambiguous mutation even if later operations succeed. Use Nest's
`enableShutdownHooks(["SIGINT", "SIGTERM"])` and `withDuraxisBootstrap` around create/init/listen
with `abortOnError: false` to cover bootstrap failures. On Windows, a watch runner must cooperate
with shutdown; forced termination cannot provide graceful cleanup. SIGKILL, OOM and abrupt
termination require the offline procedure. Drivers install no global signal handlers.

## Reconstruction fallback

Use reconstruction when safe in-place verification fails, including missing ownership/control
records in a populated namespace, incompatible formats, unresolved transaction ownership or
insufficient consistency evidence. It remains a separately verified procedure. The same isolation,
quiescence and backup preconditions apply.

1. Stop application traffic, background jobs, CLI and migration processes. Terminate the owning
   process and disable its restart policy. Revoke its write credentials/role sessions and prevent
   reacquisition. Ensure all previously admitted requests have finished; a local timeout is not
   proof of remote completion. If source quiescence cannot be established, stop recovery.
2. Preserve a complete coherent source backup (all current objects and provider versions as
   appropriate), configuration, cursor keys and unresolved transaction IDs under restricted access.
   Keep the source unchanged throughout reconstruction and verification. Never expire managed data.
3. Use dedicated recovery credentials with source read/list and target conditional-put/read/list
   permissions. Choose a fresh, empty target prefix. Source and target must use stable V1 and
   suitable byte/request budgets. Beta databases are rejected; there is no beta recovery or upgrade reader.
4. Stream every live logical object through `get`/conditional `put`. Compare each target payload
   byte-for-byte. Include control heads, indexes, history, outcome and ownership tables; copying
   documents alone loses transaction evidence. The target claim remains held by the same driver
   until verification finishes. Do not run application traffic against either namespace.
5. Open Core with the target driver, run integrity/history checks and reconcile every retained
   transaction ID. Compare schema, application row counts, generated sequences and representative
   reads with the frozen source. Verify backup restoration independently. Any mismatch, read failure,
   resource failure, source change or unknown evidence stops cutover. Retain failed targets as
   diagnostic artifacts and use a new empty namespace for another attempt.
6. Close verified target and source drivers, update application/IAM configuration to the target's
   encoded physical root, start exactly one application runtime and verify health before traffic.
   Preserve the frozen source and backup for rollback. Never merge old and new writer histories.
   A rollback after new writes requires a separately reviewed data reconciliation plan.

The essential copy loop uses existing public APIs (illustrative trusted administrative code):

```ts
import { S3StorageDriver } from "@duraxis/storage-s3";

export async function copyFrozenNamespace(source: S3StorageDriver, target: S3StorageDriver) {
  // Caller establishes source quiescence and fresh target before invoking this function.
  for await (const entry of source.iterate("", { pageSize: 128 })) {
    const object = await source.get(entry.key);
    if (!object || object.version !== entry.version) throw new Error("Source changed");
    const result = await target.put(entry.key, object.data, { condition: { type: "if-absent" } });
    if (!result.success) throw new Error("Target is not empty");
    const verified = await target.get(entry.key);
    if (!verified || !Buffer.from(verified.data).equals(Buffer.from(object.data)))
      throw new Error("Backup verification failed");
  }
}
```

Construct the source with `recoveryReadOnly: true`. Its puts/deletes always reject before remote
I/O, and close never releases the source claim. This option grants no right to mutate an owned
namespace. Recovery reads may inspect a claim-retained namespace, so source write access must be
revoked operationally for a coherent backup. The fresh target uses default ownership mode.

Physical tombstones and the source claim are excluded by logical iteration; live transaction
outcome evidence is copied. The procedure currently copies all live logical objects, including
obsolete immutable objects, and therefore does not guarantee reduced storage size. There is no
qualified reachable-set compactor. S3-managed old versions may amplify costs further.

Tests in `packages/storage-s3/src/__test__/ownership/runtime-ownership.spec.ts` verify reconstruction and
source mutation refusal; `pessimistic-process.spec.ts` verifies a real child-process crash using
SDK HTTP and retained committed evidence. `ownership-process.spec.ts` exercises a killed NestJS
runtime, CLI in-place recovery, preserved migrations/outcomes/sequences, and cooperative restarts.
These are local protocol tests. Rehearse restoration and verify SSE, IAM and service configuration
for your deployment. Infrastructure-specific integration tests provide additional assurance when relevant.
