<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Amazon S3 Storage

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

S3StorageDriver owns its AWS SDK v3 client and accepts bucket, prefix, client region/endpoint options and request budgets. Use a pre-existing general-purpose bucket and the default credential provider chain. Each mutation uses conditional ETag semantics and protected stable V1 envelopes/tombstones. S3-compatible services must satisfy the same semantics independently. Mutating timeouts remain unknown and are not blindly replayed. Fresh namespace admission requires read-only LIST authorization as well as normal read/conditional-put permissions; no production DeleteObject permission is required. Destructive shared-storage GC remains unsupported because distributed snapshot/preparation protection is not established. See [S3 deployment](../guides/s3-deployment.md) and [format/authorization details](../reference/s3-details.md).

## Configure an application

Shared ownership is the default. Its persistent admission marker permits immediate reopening
after forced process termination. Configure `ownership: "exclusive"` explicitly when a single
runtime must own the namespace. Concurrent shared writers remain experimental.
See [ownership modes and transitions](../reference/s3-details.md#default-ownership-layout-and-recovery-options).

Create the bucket and an appropriately scoped application role before startup. The [compile-validated configuration](../examples/s3-config.ts) uses the AWS SDK's default credential chain and does not contain static credentials:

```ts
import { defineDuraxisConfig } from "@duraxis/core";
import { S3StorageDriver } from "@duraxis/storage-s3";

export const config = defineDuraxisConfig({
  driver: () => {
    const bucket = process.env.DURAXIS_S3_BUCKET;
    if (!bucket) throw new Error("DURAXIS_S3_BUCKET is required");
    return new S3StorageDriver({
      bucket,
      prefix: process.env.DURAXIS_S3_PREFIX ?? "duraxis-workspace",
      client: { region: process.env.AWS_REGION ?? "us-east-1" },
    });
  },
  migrations: true,
  schema: { mode: "validate" },
});
```

Set the bucket, prefix and region for your environment, provide credentials through the SDK provider chain, and grant the operations described in [S3 deployment](../guides/s3-deployment.md). Apply reviewed migrations before starting the runtime. A prefix separates object names but is not an authorization boundary; enforce access with IAM and bucket policy. Factory ownership closes the client with the runtime. Verify configuration and migration status before accepting traffic, and reconcile an uncertain publication before retrying a business operation. No AWS access is needed to compile this example.
