<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your choice. Your database.</strong></p>

# Choose your adoption path

Duraxis runs inside your TypeScript/Node.js application. Read [Why Duraxis](../product/why-duraxis.md) for the embedded model, supported choices and trade-offs; the [architecture overview](../architecture/overview.md) shows where integrations, engines, codecs and drivers fit.

Use [Core](quick-start.md) for explicit document APIs, [standalone ORM](standalone.md) for typed entities and repositories, or [NestJS](nestjs.md) for injected transaction-bound services. Each walkthrough includes initialization, a write, a query and cleanup.

The examples share Users, Projects, Documents, Comments and Tags as a domain. Begin with Memory for an isolated executable example, then select Disk or S3 for persistence. Shared configuration keeps connection choices consistent between runtime and CLI. Review [driver choice](../storage/choosing-a-driver.md) and [physical composition](../architecture/apse/README.md) before changing persistence options; supported combinations and maturity are listed in [compatibility](../reference/compatibility.md).

The official initializer is `npx --package @duraxis/cli@latest duraxis init`. Run it in the application package. Inspect its plan with `--dry-run --no-install` before changing an existing project. [Installation](installation.md) describes runtime and TypeScript settings.

Duraxis V1 is stable and generally available. Start with the supported APIs and storage backends described in the [stability contract](../reference/stability.md). CPSE remains the default engine; APSE fixed/manual built-in compositions are stable and opt-in. Automatic APSE maintenance and custom codecs/drivers remain experimental.
