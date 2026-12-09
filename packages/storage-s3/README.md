<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/storage-s3

Use conditional Amazon S3 objects beneath the Duraxis engine. Part of Duraxis, the embedded database framework for TypeScript. S3StorageDriver, S3StorageDriverOptions, conditional object operations, metrics and lifecycle.

Optional query optimization and adaptive retrieval are described in the [query optimization guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/queries/optimization.md).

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

This quick start opens live storage when queried. Provision a supported bucket and IAM credentials through the normal provider chain. Use one owning runtime per namespace. IAM must cover the encoded physical root and sibling runtime claim. Reconcile uncertain mutations; interruption can retain ownership. Inspect with `duraxis ownership:status`, then use confirmed offline recovery after isolation, quiescence, backup and integrity verification. Reconstruction remains the fallback; never delete the claim. Stable V1 physical envelopes are required. Destructive distributed GC is unsupported.

## Offline ownership administration

Use `duraxis ownership:recover --dry-run` to validate without mutations. After stopping and isolating
the previous runtime and establishing that it cannot restart or have outstanding writes, use
`duraxis ownership:recover --expected-version '<etag>' --confirm-offline --yes`.
The CLI validates Core data, indexes, history and outcomes before conditionally releasing the claim.

Library integrations may use `S3OwnershipRecovery` (or `driver.ownershipRecovery()`) and supply
`validate: storage => verifyOfflineRecovery(storage, databaseOptions)` from `@duraxis/core`.
Always close the administrator in finally. The validation callback is mandatory: storage-s3 owns
physical envelopes while Core owns database formats and transaction evidence. Custom callbacks
must provide equivalent read-only checks; an empty callback cannot establish database consistency.
The supplied reader rejects writes. An expected ETag and operator confirmation are not fencing.
No mutation is retried after an ambiguous result. See the
[offline recovery guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/operations/s3-offline-recovery.md)
for preconditions, integrity limits and the reconstruction fallback.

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
<a id="physical-stable V1"></a>

## 1.0.0 supported scope

This package is part of Duraxis V1, the stable, generally available embedded database framework for TypeScript and Node.js. The [stability contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/stability.md) governs supported APIs and storage compatibility. S3 defaults to one owning runtime per isolated namespace; application requests and transactions remain concurrent. Shared-engine S3 operation requires deliberate experimental opt-in. Destructive S3 GC is unavailable. Stop the owning application before a separate CLI or migration runtime accesses its namespace.

All 0.x releases were beta releases. Duraxis 1.0.0 establishes the first stable public APIs and persistence formats at V1. Beta storage is unsupported: use a fresh directory or S3 namespace. See the [stable format contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/architecture/physical-formats.md) for rejection, recovery and future versioning rules.
