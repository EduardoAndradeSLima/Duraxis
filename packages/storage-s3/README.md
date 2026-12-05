<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/storage-s3

Use conditional Amazon S3 objects beneath the Duraxis engine. Part of Duraxis, the embedded database framework for TypeScript. S3StorageDriver, S3StorageDriverOptions, conditional object operations, metrics and lifecycle.

## Installation

```bash
npm install @duraxis/core @duraxis/storage-s3
```

Requires Node.js 24.15.0+. Install compatible package versions according to their declared dependencies and peers; packages version independently.

## Quick start

```ts
import { DuraxisDatabase } from "@duraxis/core";
import { S3StorageDriver } from "@duraxis/storage-s3";
const database = new DuraxisDatabase({
  storage: new S3StorageDriver({
    bucket: "application-data",
    prefix: "documents",
    client: { region: "us-east-1" },
  }),
});
try {
  console.log(await database.getCollectionDefinitions());
} finally {
  await database.close({ closeStorage: true });
}
```

## Integration and operating contract

[Start with the application guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/storage/amazon-s3.md). [Detailed API and operational conditions](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/s3-details.md) preserve the full contract, including lifecycle, format compatibility, resource limits and recovery. [Public exports and return types](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/storage-s3-api.md) distinguish application entry points from extension APIs.

This quick start opens live storage when queried. Provision a supported bucket and IAM credentials through the normal provider chain. Trust all prefix writers, verify conditional semantics, reconcile uncertain mutations and separate listing/deletion permissions. Format 2 is required; destructive distributed GC is unsupported.

## Existing documentation anchors

Earlier section links remain mapped to the centralized detailed contract.

<a id="duraxisstorage-s3"></a>
<a id="installation-and-standalone-usage"></a>
<a id="nestjs"></a>
<a id="configuration-and-credentials"></a>
<a id="storage-format-versions-and-conditions"></a>
<a id="transactions-uncertain-outcomes-and-errors"></a>
<a id="lifecycle-gc-and-metrics"></a>
<a id="permissions-and-operational-costs"></a>
<a id="tests"></a>
<a id="physical-format-2"></a>
