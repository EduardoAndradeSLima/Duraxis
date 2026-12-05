<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Deploy with Amazon S3

Keep the engine in the application while using shared conditional object persistence.

## Scenario and requirements

Cooperating application instances need stable namespaces, trusted writers and bounded I/O.

## Architecture and configuration

Use S3StorageDriver with a pre-existing general-purpose bucket, a dedicated prefix and IAM role credentials. Start from the [working standalone application](../examples/standalone.ts) and [shared configuration](../fundamentals/configuration.md).

## Implementation walkthrough

Create `src/duraxis.config.ts` from the [compile-checked configuration](../examples/s3-config.ts). Supply `DURAXIS_S3_BUCKET`, `DURAXIS_S3_PREFIX` and `AWS_REGION` through your deployment. The factory uses the AWS SDK default credential chain; provision a role with access to the dedicated prefix. Add the Workspace entities or explicit discovery directories before using `createORM(config)`. Initialize from the shared configuration and close the ORM during shutdown. Apply migrations with compatible writers coordinated before startup. Do not run the example against cloud storage during documentation verification.

Grant read/conditional-put for data access; separate list/delete maintenance permissions. Keep cursor encryption material stable across application instances.

## Operation and verification

Verify service conditional semantics, request deadlines, lease clock assumptions and unknown-outcome reconciliation. Destructive shared-storage GC is unsupported; listing objects is not proof they can be deleted.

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
