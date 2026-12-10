<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Application and storage security

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Treat executable config, migration callbacks and custom adapters as trusted code. Grant backing-directory/bucket access only to protocol participants. Apply authorization in application services and use accessScope/cursor binding where relevant. Namespaces isolate logical keys, not hostile writers with raw storage access. Validate transport input before repository writes; document admission adds schema and JSON safety. Keep credentials out of CLI arguments/config literals. See the [current security specification](production-hardening.md) and [historical reviews](../engineering-reports/README.md).

## Prepare and verify a deployment

Authenticate callers and authorize each operation in the service layer before invoking a repository. Give the application identity only the storage permissions needed for its namespace, and isolate administrative listing or deletion privileges. Store credentials and cursor keys in the deployment's secret mechanism, not source files or CLI arguments. Review migrations and executable configuration as code with the same privileges as the application.

Verify that an unauthorized caller cannot access another tenant through either a normal read or a cursor continuation. Verify that a separate identity cannot write database objects directly. Enable logging for authentication failures and administrative changes without logging secrets or cursor tokens. For S3, follow the [driver deployment requirements](../guides/s3-deployment.md); for local Disk, protect the entire directory and its ownership guards.
