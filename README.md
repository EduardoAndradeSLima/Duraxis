<p align="center">
  <img src="assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

Duraxis is an embedded database framework for TypeScript and Node.js. It brings a transactional document engine, typed ORM, native queries, schema migrations and pluggable storage into your application; it is not a hosted database server.

Use Duraxis when you want transactional persistence inside a Node.js process and control over where data is stored. Choose another database when you need a separately operated server, a managed service, or a storage model outside the documented driver contracts.

## Install

Node.js 24.15.0 or newer is required. Install Core and a driver, then follow the [Core quick start](docs/getting-started/quick-start.md). Other entry points are the [standalone ORM quick start](docs/getting-started/standalone.md) and [NestJS quick start](docs/getting-started/nestjs.md).

```bash
npm install @duraxis/core @duraxis/storage-memory
```

## First database

<!-- docs-example: readme-core -->

```ts
import assert from "node:assert/strict";
import { createDatabase, defineDuraxisConfig } from "@duraxis/core";
import { MemoryStorageDriver } from "@duraxis/storage-memory";

const database = await createDatabase(
  defineDuraxisConfig({ driver: () => new MemoryStorageDriver() }),
);
try {
  await database.defineCollection({
    name: "orders",
    fields: {
      id: { type: "string", primary: true },
      status: { type: "string", required: true },
    },
    indexes: [],
  });
  await database.transaction((tx) =>
    tx.insertDocument("orders", { id: "order-1", status: "open" }),
  );
  const order = await database.getDocument("orders", "order-1");
  assert.equal(order?.status, "open");
  console.log(order);
} finally {
  await database.close();
}
```

Expected output is `{ id: "order-1", status: "open" }`. Memory is volatile and the factory-created driver is closed with the database. For persistence, use [Disk](docs/storage/disk.md) and verify close/reopen behavior before deployment.
This exact block is validated against and executed from [its canonical example source](docs/examples/readme-core.ts).

## Learn by task

- [Start](docs/getting-started/README.md): choose Core, ORM or NestJS and run the first application.
- [Build](docs/guides/README.md): model data, query it and coordinate application changes.
- [Deploy & Operate](docs/operations/README.md): choose storage, manage migrations and operate safely.
- [Reference](docs/reference/README.md): inspect public APIs, compatibility and errors.

## Stability

CPSE is the default physical engine. APSE fixed/manual built-in compositions are stable and must be selected explicitly; automatic maintenance and custom codec/driver combinations remain experimental. Built-in codecs can be selected independently, but changing codec configuration does not convert existing data. S3 SDK test transport establishes functional driver integration, not live AWS performance or service qualification; consult [compatibility and maturity](docs/reference/compatibility.md) before relying on a capability.

## Community

Duraxis is open source under the [ISC license](LICENSE). See [contributing](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md), [security policy](SECURITY.md), [support](SUPPORT.md) and [governance](GOVERNANCE.md).
