<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Deploy with Amazon S3

Shared ownership is the default. Its admission marker remains
present across abrupt process termination and allows the next runtime to open without offline
process-ownership recovery. Concurrent writers remain experimental; existing transaction locks,
fencing and unknown-outcome reconciliation still apply. Configure `ownership: "exclusive"` explicitly.

Keep the engine in the application while using conditional object persistence. Concurrent shared writers remain experimental.

## Scenario and requirements

One database runtime serves concurrent application requests and transactions. Independent namespaces in one bucket are supported; distributed engine scaling and automatic failover are outside the stable contract.

## Architecture and configuration

Use S3StorageDriver with a pre-existing general-purpose bucket, a dedicated prefix and IAM role credentials. Start from the [working standalone application](../examples/standalone.ts) and [shared configuration](../fundamentals/configuration.md).

## Implementation walkthrough

Create `src/duraxis.config.ts` from the [compile-checked configuration](../examples/s3-config.ts). Supply `DURAXIS_S3_BUCKET`, `DURAXIS_S3_PREFIX` and `AWS_REGION` through your deployment. The factory uses the AWS SDK default credential chain; provision a role with access to the dedicated prefix. Add the Workspace entities or explicit discovery directories before using `createORM(config)`. Initialize from the shared configuration and close the ORM during shutdown. Apply migrations while the application owner is shut down. Do not run the example against cloud storage during documentation verification.

Grant read/conditional-put on the encoded physical namespace root, including its runtime claim; initial creation also requires bounded LIST access to the configured literal prefix, previous beta ownership root for rejection, and stable encoded root. Inability to establish freshness fails closed; separate list/delete maintenance permissions. Keep cursor encryption material stable across application instances.

## Operation and verification

Verify service conditional semantics, request deadlines, remote ownership and unknown-outcome reconciliation. Claims never expire. After interruption use the [offline recovery procedure](../operations/s3-offline-recovery.md); never delete a claim to force takeover. Amazon S3 is stable within the [supported operating contract](../reference/stability.md). Destructive shared-storage GC is unsupported; listing objects is not proof they can be deleted.

Use [queries](../queries/introduction.md), [transaction errors](../transactions/error-handling.md) and [deployment controls](../operations/deployment.md) when extending this scenario. These guides describe implementation choices, not existing customer deployments.

## Configuration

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

Install `@duraxis/core`, `@duraxis/storage-s3`, your application layer and the CLI. Generate and apply the initial migration before application startup. Verify connectivity with `duraxis storage:check --live` only after explicitly configuring the target environment. A successful check reads catalog metadata; it is not a full backup or service qualification. This documentation's validation compiles the configuration without connecting to AWS.
