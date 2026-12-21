<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/storage-s3

Conditional Amazon S3 persistence for an embedded Duraxis runtime. Configure the AWS SDK credential chain; do not put credentials in application configuration. Shared ownership supports compatible reopen/hot-reload scenarios but is not a stable concurrent shared-writer guarantee. Destructive S3 garbage collection is unsupported.

```bash
npm install @duraxis/core @duraxis/storage-s3
```

See [S3 configuration](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/storage/amazon-s3.md), [deployment limits](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/guides/s3-deployment.md) and the [S3 API](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/storage-s3-api.md). Test-transport results are not live AWS qualification.
