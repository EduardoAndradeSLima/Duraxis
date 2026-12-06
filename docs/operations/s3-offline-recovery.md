<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# S3 offline recovery and namespace reconstruction

Use this procedure after an interrupted owner or an ambiguous mutation leaves a non-expiring
claim, or for a coherent backup of a database already using stable V1. There is no automatic
in-place takeover. Never delete, expire, edit or restore a `runtime` claim to force another owner.
The [stability contract](../reference/stability.md) defines the supported operating model.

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

Tests in `packages/storage-s3/src/__test__/runtime-ownership.spec.ts` verify reconstruction and
source mutation refusal; `pessimistic-process.spec.ts` verifies a real child-process crash using
SDK HTTP and retained committed evidence. These are local protocol tests. Rehearse restoration and verify SSE, IAM and service configuration for your deployment. Infrastructure-specific integration tests provide additional assurance when relevant.
