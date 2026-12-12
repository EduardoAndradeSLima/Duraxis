<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Distributed ownership

Duraxis V1 is stable and generally available; the [stability contract](../reference/stability.md) defines supported public scope. S3 defaults to shared ownership, allowing ordinary hot reload and reopening after abrupt runtime termination without global ownership recovery. Concurrent shared writers remain experimental and use the same stable V1 storage representation. Configure `ownership: "exclusive"` explicitly for one owning runtime per encoded namespace, with concurrent requests and transactions. Destructive S3 GC is unavailable regardless of configuration. In exclusive mode, a crash or ambiguous mutation retains ownership; use [offline recovery](../operations/s3-offline-recovery.md), never lease expiry or deletion of the runtime claim, to restore service. Distributed coordination details below do not grant stable multi-instance support.

Core stores immutable lock/lease tables referenced by the authoritative Control Head. A physical transaction owns a lease and fencing priority. Publication validates ownership and preserves control roots against the final expected CAS version. Data publication and terminal revocation share that CAS. Lease expiry alone never grants ownership; explicit recoveryClockSkewMs is an operator clock-skew assumption used by conditional revocation/grant. All writers must participate in the protocol. The [full coordination specification](distributed-specification.md) documents renewal, absence, lazy snapshots, preparation reuse and recovery races.

## Experimental cooperating writers

For deliberately experimental concurrent shared-writer operation, use default shared ownership on each S3 driver and point all cooperating instances at the same stable V1 storage namespace and ensure the storage driver supports the conditional operations required by Core. Do not bypass the protocol with direct writes to database objects. For Memory this coordination is local to the driver instance; Disk requires its documented exclusive ownership; S3 deployments require correctly configured shared storage and IAM.

On a lost or expired owner, acquisition is subject to the configured recovery and clock-skew assumptions, rather than a client simply deciding a lease has expired. Treat lock unavailability and ownership loss as failed work, and handle uncertain publication separately. See [distributed concurrency architecture](../architecture/distributed-locks.md) and the [full specification](distributed-specification.md) for fencing, renewal and recovery races.
