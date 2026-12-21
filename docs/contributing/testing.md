<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Testing

Build first (tests consume workspace build artifacts): `pnpm build`. The default `pnpm test:run` runs all Vitest projects; live S3 is skipped unless explicitly enabled. `pnpm test` builds first. Tests live in the package that owns the behavior. Core groups query, schema, transactions, recovery, resources, persistence and `physical/{admission,codecs,migration}` under `src/__test__`; CLI groups setup, commands and compatibility; Disk groups driver, persistence and conformance; S3 groups driver, ownership, concurrency, conformance and live integration. Colocated index tests remain with the index implementation. Storage contract cases are shared through the private `storage-testkit` package. Use file filters to select overlapping categories; these are not mutually exclusive.

| Category                                    | Command after build                                                                                                          |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| All automated tests                         | `pnpm test:run`                                                                                                              |
| Core unit, transaction and regression tests | `pnpm exec vitest run --project @duraxis/core`                                                                               |
| Driver contract                             | `pnpm exec vitest run storage-conformance.spec.ts`                                                                           |
| Disk integration and recovery               | `pnpm exec vitest run --project @duraxis/storage-disk`                                                                       |
| S3 simulated integration and concurrency    | `pnpm exec vitest run --project @duraxis/storage-s3`                                                                         |
| ORM, NestJS, migrations, CLI integration    | `pnpm exec vitest run --project @duraxis/orm --project @duraxis/nestjs --project @duraxis/migrations --project @duraxis/cli` |
| B+ tree integrity                           | `pnpm exec vitest run bptree`                                                                                                |
| Concurrency and fault injection             | `pnpm exec vitest run pessimistic`                                                                                           |
| External consumer and export validation     | `pnpm pack:check:built`                                                                                                      |

The suite includes deterministic race and lost-response cases, structural/index checks, schema and foreign-key cases, resource limits and recovery tests. Some file names cover multiple categories; these commands do not claim exhaustive isolation by type. There is no separately maintained comprehensive property-based or crash-at-every-write suite. Do not treat the loopback S3 simulator as AWS. Coverage can be inspected with `pnpm test:coverage`.

## Skips and platform requirements

- Live S3 is skipped unless `DURAXIS_S3_INTEGRATION=1`; a bucket is then mandatory. It writes test objects and requires credentials and permissions; see [S3 integration test](../../packages/storage-s3/src/__test__/live/s3-integration.spec.ts). Optional region, endpoint and path-style variables are defined there. Run only against a designated test bucket: `pnpm exec vitest run s3-integration.spec.ts` with those environment variables set.
- Disk dead-process recovery checks require Linux; the unsupported-platform check runs elsewhere. These exercise platform-specific process identity and ownership recovery.
- The S3 suspended-process fencing test requires POSIX process signals and skips Windows. The CLI cross-process migration cancellation test also skips Windows.
- The installed-package CLI test skips under Plug'n'Play because it relies on the normal installed package layout.

PR Windows compatibility runs the explicit 100-file list in [`windows-test-inventory.mjs`](../../scripts/ci/windows-test-inventory.mjs). It includes the platform-sensitive Core and CLI suites, Disk filesystem/locking cases, and S3 process/signal/concurrency suites, including the nested document regression. It excludes the following groups because their PR coverage exercises package-level contracts without native filesystem, path, lock, or process assumptions: ORM (seven query/schema/mapping tests), NestJS (two integration/decorator tests), Memory (two driver tests and one shared conformance test), and S3's in-memory fake-transport driver/conformance suites. The live S3 suite remains separately opt-in. The full suite still runs on Windows in extended/prepublication validation. Disk dead-process recovery checks require Linux; the unsupported-platform check runs elsewhere. The S3 suspended-process fencing test requires POSIX process signals and skips Windows. The CLI cross-process migration cancellation test also skips Windows. The installed-package CLI test skips under Plug'n'Play because it relies on the normal installed package layout. Stress scripts in `scripts/stress` are explicit long-running checks, separate from normal CI. External packaging validation installs packed artifacts into a temporary consumer; it needs the package-manager cache or network access.
