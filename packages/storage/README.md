<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/storage

Shared `StorageDriver` contracts for Duraxis storage implementations. This package defines the driver boundary; install a driver to persist data.

```bash
npm install @duraxis/storage @duraxis/storage-memory
```

Compare [Memory, Disk, S3 and custom drivers](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/storage/choosing-a-driver.md). A custom driver must implement the conditional and bounded operations required by the [storage contract](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/storage-api.md).
