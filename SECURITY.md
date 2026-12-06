<p align="center">
  <img src="assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Security policy

## Report privately

Use [GitHub Private Vulnerability Reporting](https://github.com/Joaopdiasventura/Duraxis/security/advisories/new) for suspected security vulnerabilities and sensitive data-integrity defects. If that channel is unavailable, contact the current maintainer at [joaopdias.dev@gmail.com](mailto:joaopdias.dev@gmail.com), the address declared in the repository manifest. This is a maintainer contact, not a staffed security service.

Do not open a public issue containing an undisclosed vulnerability, credentials, connection secrets, personal information, production records or database dumps. Ordinary non-sensitive defects belong in the [bug form](https://github.com/Joaopdiasventura/Duraxis/issues/new/choose). When uncertain whether a corruption or isolation defect creates a security exposure, report privately first.

Include affected package versions or commit, Node.js/platform, driver and topology, expected versus observed behavior, potential impact and a minimal synthetic reproduction. For integrity reports, include transaction mode, migration/format state and relevant failure conditions when known. Share only sanitized logs initially; arrange any necessary sensitive evidence privately with the maintainer. Do not test against systems or data you do not own or have permission to assess.

## Scope

Relevant concerns include transaction isolation or atomicity violations, data corruption, unauthorized storage mutation, namespace ownership bypass, concurrency or fencing failures, migration integrity failures, unsafe recovery, resource exhaustion, dependency and software supply chain vulnerabilities, and credential exposure. Report failures of documented boundaries even when application authentication or infrastructure permissions are managed outside Duraxis.

Maintainers assess reports, seek clarification, coordinate a fix and regression evidence, and agree on appropriate public advisory and release information with the reporter. Keep details private while assessment and remediation are in progress. Disclosure should provide affected versions, impact, mitigations and fixed versions when established, without exposing private data. There are no fixed response or remediation deadlines, security SLAs or bug bounty commitments. Maintainers control project advisories and release decisions under [governance](GOVERNANCE.md).

## Versions and evidence

Duraxis V1 and all nine public packages are stable. The [stability contract](docs/reference/stability.md) defines maturity and supported boundaries; the [release policy](docs/contributing/release-policy.md) governs ongoing fixes and publication. Packages version independently; check package-specific release notes and registry metadata for the version installed.

No formal security maintenance window, LTS policy or backport matrix has been established. Report suspected issues in any version, stating the exact versions; acceptance of a report does not promise a fix for every historical release. The latest stable package versions are the starting point for investigation. All 0.x versions are beta and their persistence formats have no stable compatibility guarantee.

The [compatibility record](docs/reference/compatibility.md) describes runtime, peer and format requirements. Deployment-specific assurance is distinct from stable software classification. Infrastructure suites remain available when relevant; no universal real AWS execution requirement is imposed on stable maintenance releases.

## Operating boundaries

- Stable S3 operation has **one owning runtime per namespace**; concurrent transactions within that runtime remain supported. Multi-runtime S3 requires explicit experimental opt-in. Destructive S3 garbage collection is unsupported. Follow the [S3 contract](docs/storage/amazon-s3.md).
- Transaction guarantees are operation- and mode-specific; do not assume universal serializability. Consult [isolation](docs/transactions/isolation.md) and the [transaction specification](docs/transactions/distributed-specification.md).
- Local emulators and simulated S3 tests do not qualify real AWS. Process termination tests do not establish universal filesystem power-loss durability. Deployment-specific evidence is required; see [production hardening](docs/operations/production-hardening.md).
- Follow [backup and recovery](docs/operations/backup-recovery.md), [unknown outcome reconciliation](docs/operations/unknown-outcomes.md) and [S3 offline recovery](docs/operations/s3-offline-recovery.md). Do not improvise claim deletion or storage edits to recover ownership.

The [security architecture](docs/architecture/security-architecture.md), [storage contract](docs/architecture/storage-contract.md), [physical formats](docs/architecture/physical-formats.md) and [security practices](docs/operations/security-practices.md) are canonical. This policy does not expand their guarantees or authorize unsupported recovery procedures.
