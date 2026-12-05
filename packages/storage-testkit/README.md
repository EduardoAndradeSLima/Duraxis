<p align="center">
  <img src="https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# @duraxis/storage-testkit

Private workspace package containing shared storage driver conformance cases. It is not published. Driver tests supply their own setup and invoke the shared contract suite; see `src/storage-conformance.ts` and each driver's conformance spec. Run the suites as described in the [testing guide](../../docs/contributing/testing.md).

## Workspace use

This package is private and is not installed from npm. Driver maintainers import defineStorageConformanceSuite from @duraxis/storage-testkit inside the workspace and supply createDriver, cleanup and driver-specific setup as required by its typed options. The suite is invoked by the official driver tests.

Run `pnpm build` then `pnpm test:run --project @duraxis/storage-memory` to exercise an existing integration. It validates storage results and conditional semantics; distributed adapters also require independent-client/fault tests. Node.js 24.15.0+ and the repository package-manager version apply.

## Central documentation

[Application and operating guide](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/contributing/workflow.md), [framework ecosystem](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/product/ecosystem.md) and [compatibility](https://github.com/Joaopdiasventura/Duraxis/blob/main/docs/reference/compatibility.md) connect this package to Core, ORM, migrations and driver ownership.
