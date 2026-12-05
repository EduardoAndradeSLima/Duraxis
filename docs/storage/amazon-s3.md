<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Amazon S3 Storage

S3StorageDriver owns its AWS SDK v3 client and accepts bucket, prefix, client region/endpoint options and request budgets. Use a pre-existing general-purpose bucket and the default credential provider chain. Each mutation uses conditional ETag semantics and protected format-2 envelopes/tombstones. S3-compatible services must satisfy the same semantics independently. Mutating timeouts remain unknown and are not blindly replayed. Listing/deletion are separate permissions. Destructive shared-storage GC remains unsupported because distributed snapshot/preparation protection is not established. See [S3 deployment](../guides/s3-deployment.md) and [format/authorization details](../reference/s3-details.md).

## Configure an application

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
