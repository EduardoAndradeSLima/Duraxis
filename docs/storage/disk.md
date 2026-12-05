<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Disk Storage

Open AsyncDiskStorageDriver with a local directory and await close on shutdown. The driver owns a checksummed journal and immutable sharded object files. Its owner/recovery guards prevent another process from using that directory concurrently. Manual recovery requires verified exclusive access; optional dead-process recovery is limited to explicitly supported local Linux environments. Directory synchronization capability and actual hardware power-loss behavior are distinct. The [complete Disk operating contract](../reference/disk-details.md) specifies guard handling, format compatibility and synchronization.

## Open, write and reopen

The [executable Disk example](../examples/disk.ts) creates a temporary directory, opens the driver through a shared configuration factory, defines a collection and inserts `user-1`. It closes the database, opens a new database against the same directory and asserts that the record remains available. Run `pnpm validate:docs:examples` after building; its temporary directory is removed in `finally`.

For an application, install `@duraxis/core` and `@duraxis/storage-disk`, then use a durable, trusted local directory:

```ts
import { defineDuraxisConfig } from "@duraxis/core";
import { AsyncDiskStorageDriver } from "@duraxis/storage-disk";

export const config = defineDuraxisConfig({
  driver: () => AsyncDiskStorageDriver.open({ directory: "./data/workspace" }),
});
```

The factory-created driver is owned by `createDatabase(config)` or `createORM(config)` and closes with that runtime. A supplied instance is externally owned unless closure is explicitly requested. Do not start a second process or CLI migration against the same directory while the application owns it. On an ownership conflict, investigate the owner and recovery guard; manual recovery requires verified exclusive access. Rehearse backup and restore on the target filesystem and inspect the driver's reported directory-sync capability before relying on a power-loss assumption.
